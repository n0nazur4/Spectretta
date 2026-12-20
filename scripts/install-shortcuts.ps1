[CmdletBinding()]
param(
    [ValidateSet('Development','Stop','Migrate','Uninstall')] [string]$Mode = 'Development',
    [string]$InstallRoot,
    [string]$Desktop = [Environment]::GetFolderPath('DesktopDirectory'),
    [string]$Programs = [Environment]::GetFolderPath('Programs'),
    [string]$Startup = [Environment]::GetFolderPath('Startup'),
    [switch]$Autostart
)
$ErrorActionPreference = 'Stop'
# NSIS launches this script from its plugin directory, which can contain a
# System.dll plugin that shadows the framework assembly used by Add-Type.
[Environment]::CurrentDirectory = $PSHOME
Set-Location -LiteralPath $PSHOME
if ($Mode -eq 'Development') {
    $InstallRoot = Split-Path -Parent $PSScriptRoot
}
if (!$InstallRoot -or ![IO.Path]::IsPathRooted($InstallRoot)) { throw 'An absolute installation path is required.' }
Add-Type -Namespace Spectretta -Name InstallPaths -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
public static extern uint GetLongPathName(string path, System.Text.StringBuilder result, uint capacity);
[DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
public static extern uint GetShortPathName(string path, System.Text.StringBuilder result, uint capacity);
'@

function Get-LongPath([string]$Path) {
    $fullPath = [IO.Path]::GetFullPath($Path)
    $buffer = New-Object Text.StringBuilder 32768
    $length = [Spectretta.InstallPaths]::GetLongPathName($fullPath, $buffer, $buffer.Capacity)
    if ($length -and $length -lt $buffer.Capacity) { return $buffer.ToString() }

    # A shortcut may point to an executable removed by an earlier upgrade.
    # Expand its existing parent even when the executable cannot be resolved.
    $parent = [IO.Path]::GetDirectoryName($fullPath)
    if ($parent) {
        $length = [Spectretta.InstallPaths]::GetLongPathName($parent, $buffer, $buffer.Capacity)
        if ($length -and $length -lt $buffer.Capacity) {
            return [IO.Path]::Combine($buffer.ToString(), [IO.Path]::GetFileName($fullPath))
        }
    }
    return $fullPath
}

$InstallRoot = Get-LongPath $InstallRoot
$legacyNames = @('ToolPerch', 'AI 桌宠', 'AI桌宠')
$currentName = 'Spectretta'
$target = Join-Path $InstallRoot 'Spectretta.exe'
$ownedTargets = @($target) + @($legacyNames | ForEach-Object { Join-Path $InstallRoot ($_ + '.exe') })

function Test-OwnedTarget([string]$Path) {
    return $Path -and [IO.Path]::IsPathRooted($Path) -and $ownedTargets -contains (Get-LongPath $Path)
}

function Get-ProcessCommandLine([int]$ProcessId) {
    try {
        return [string](Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId").CommandLine
    } catch {
        return ''
    }
}

function Test-HelperProcess([string]$CommandLine) {
    return $CommandLine -and $CommandLine -match '(^|[\s"])--type='
}

function Test-IsolatedInstance([string]$CommandLine) {
    return $CommandLine -and $CommandLine -match '--data-dir='
}

function Test-AsarHasLifecycleMember([string]$AsarPath) {
    $stream = $null
    try {
        $stream = [IO.File]::Open($AsarPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        if ($stream.Length -lt 16) { return $false }
        $sizeBuf = New-Object byte[] 8
        if ($stream.Read($sizeBuf, 0, 8) -ne 8) { return $false }
        $headerSize = [BitConverter]::ToUInt32($sizeBuf, 4)
        if ($headerSize -lt 8 -or $headerSize -gt 16MB -or ($stream.Length -lt (8 + $headerSize))) { return $false }
        $headerBuf = New-Object byte[] $headerSize
        if ($stream.Read($headerBuf, 0, [int]$headerSize) -ne [int]$headerSize) { return $false }
        $jsonLen = [BitConverter]::ToInt32($headerBuf, 4)
        if ($jsonLen -lt 2 -or (8 + $jsonLen) -gt $headerSize) { return $false }
        $json = [Text.Encoding]::UTF8.GetString($headerBuf, 8, $jsonLen)
        $header = $json | ConvertFrom-Json
        $node = $header
        foreach ($part in @('src', 'main', 'update-lifecycle.js')) {
            if (!$node -or !$node.files) { return $false }
            $node = $node.files.$part
        }
        return [bool]$node
    } catch {
        return $false
    } finally {
        if ($stream) { $stream.Dispose() }
    }
}

function Test-QuitApiSupport([string]$Root) {
    $member = 'src\main\update-lifecycle.js'
    foreach ($relative in @((Join-Path 'resources\app' $member), (Join-Path 'resources\app.asar.unpacked' $member))) {
        $unpacked = Join-Path $Root $relative
        if (Test-Path -LiteralPath $unpacked -PathType Leaf) { return $true }
    }
    $asar = Join-Path $Root 'resources\app.asar'
    if (Test-Path -LiteralPath $asar -PathType Leaf) {
        return Test-AsarHasLifecycleMember $asar
    }
    return $false
}

function Get-OwnedInstallProcesses([string[]]$ProcessNames) {
    $found = @()
    foreach ($process in Get-Process -Name $ProcessNames -ErrorAction SilentlyContinue) {
        if (!(Test-OwnedTarget $process.Path)) { continue }
        $found += $process
    }
    return $found
}

function Get-OwnedProcessRole($Process) {
    $commandLine = Get-ProcessCommandLine $Process.Id
    if (!$commandLine) { return 'unknown' }
    if (Test-HelperProcess $commandLine) { return 'helper' }
    if (Test-IsolatedInstance $commandLine) { return 'isolated' }
    return 'primary'
}

function Stop-OwnedInstall {
    $processNames = @($currentName) + $legacyNames
    foreach ($exe in $ownedTargets) {
        $buffer = New-Object Text.StringBuilder 32768
        $length = [Spectretta.InstallPaths]::GetShortPathName($exe, $buffer, $buffer.Capacity)
        if ($length -and $length -lt $buffer.Capacity) {
            $processNames += [IO.Path]::GetFileNameWithoutExtension($buffer.ToString())
        }
    }
    $running = @(Get-OwnedInstallProcesses $processNames)
    if ($running.Count -eq 0) { return }

    $roles = @{}
    foreach ($process in $running) { $roles[$process.Id] = Get-OwnedProcessRole $process }
    $legacyRunning = @($running | Where-Object { $_.Path -and ((Get-LongPath $_.Path) -ne (Get-LongPath $target)) })
    $blocked = @($running | Where-Object { $roles[$_.Id] -eq 'isolated' -or $roles[$_.Id] -eq 'unknown' })
    $primaries = @($running | Where-Object { $roles[$_.Id] -eq 'primary' })

    if ($legacyRunning.Count -or !(Test-Path -LiteralPath $target -PathType Leaf) -or !(Test-QuitApiSupport $InstallRoot)) {
        throw 'This installation is running a version that cannot quit safely for update. Exit Spectretta and retry. The installer will not launch an older executable or force-stop the process.'
    }
    if ($blocked.Count -and $primaries.Count -eq 0) {
        throw 'This installation still has an isolated or unidentified process. Exit every Spectretta process from this folder and retry. Isolated --data-dir instances are left running.'
    }

    $timeoutMs = 20000
    if ($env:SPECTRETTA_STOP_TIMEOUT_MS) {
        $parsed = 0
        if ([int]::TryParse($env:SPECTRETTA_STOP_TIMEOUT_MS, [ref]$parsed) -and $parsed -gt 0) { $timeoutMs = $parsed }
    }

    if ($primaries.Count) {
        $start = New-Object System.Diagnostics.ProcessStartInfo
        $start.FileName = $target
        $start.Arguments = '--quit-for-update'
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.WorkingDirectory = $InstallRoot
        $helper = [Diagnostics.Process]::Start($start)
        if (!$helper) { throw 'Could not request a normal quit from the running installation.' }
        if (!$helper.WaitForExit($timeoutMs)) {
            throw 'Timed out waiting for Spectretta to quit normally. Installation was left unchanged.'
        }
        if ($helper.ExitCode -ne 0) {
            throw "Spectretta refused to quit for update (exit $($helper.ExitCode)). Installation was left unchanged."
        }

        $deadline = [Diagnostics.Stopwatch]::StartNew()
        while ($deadline.ElapsedMilliseconds -lt $timeoutMs) {
            $leftPrimary = @(Get-OwnedInstallProcesses $processNames | Where-Object {
                $role = Get-OwnedProcessRole $_
                $role -eq 'primary' -or $role -eq 'helper'
            })
            if ($leftPrimary.Count -eq 0) { break }
            Start-Sleep -Milliseconds 200
        }
    }

    $left = @(Get-OwnedInstallProcesses $processNames)
    if ($left.Count -eq 0) { return }
    $leftBlocked = @($left | Where-Object {
        $role = Get-OwnedProcessRole $_
        $role -eq 'isolated' -or $role -eq 'unknown'
    })
    if ($leftBlocked.Count) {
        throw 'This installation still has an isolated or unidentified process. Exit every Spectretta process from this folder and retry. Isolated --data-dir instances are left running.'
    }
    throw 'Spectretta is still running after a normal quit request. Installation was left unchanged.'
}

if ($Mode -eq 'Stop') {
    Stop-OwnedInstall
    exit 0
}

# WScript.Shell can replace characters outside the system code page with '?'.
# Use the wide Shell Link interface for both the .lnk name and its contents.
if (!('Spectretta.Shortcut' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace Spectretta {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    class ShellLink {}

    // Preserve the IShellLinkW vtable order, including unused slots.
    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, IntPtr data, uint flags);
        void GetIDList(out IntPtr item);
        void SetIDList(IntPtr item);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string path);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int size);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out ushort key);
        void SetHotkey(ushort key);
        void GetShowCmd(out int cmd);
        void SetShowCmd(int cmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int size, out int index);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr window, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
    }

    public sealed class Shortcut {
        public string FullName { get; private set; }
        public string TargetPath { get; set; }
        public string Arguments { get; set; }

        public Shortcut(string path) {
            FullName = path;
            Arguments = "";
            if (!System.IO.File.Exists(path)) return;
            var link = (IShellLinkW)new ShellLink();
            try {
                ((IPersistFile)link).Load(path, 0);
                var buffer = new StringBuilder(32768);
                link.GetPath(buffer, buffer.Capacity, IntPtr.Zero, 0);
                TargetPath = buffer.ToString();
                buffer.Clear();
                link.GetArguments(buffer, buffer.Capacity);
                Arguments = buffer.ToString();
            } finally { Marshal.ReleaseComObject(link); }
        }

        public void Save(string directory, string icon, string description) {
            var link = (IShellLinkW)new ShellLink();
            try {
                var file = (IPersistFile)link;
                if (System.IO.File.Exists(FullName)) file.Load(FullName, 0);
                link.SetPath(TargetPath);
                link.SetArguments(Arguments);
                link.SetWorkingDirectory(directory);
                link.SetIconLocation(icon, 0);
                link.SetDescription(description);
                file.Save(FullName, true);
            } finally { Marshal.ReleaseComObject(link); }
        }
    }
}
'@
}
$arguments = ''
if ($Mode -eq 'Development') {
    $target = Join-Path $InstallRoot 'node_modules\electron\dist\electron.exe'
    $arguments = '"' + $InstallRoot + '"'
    $ownedTargets = @($target)
}
function Test-OwnedLink($Link) {
    return (Test-OwnedTarget $Link.TargetPath) -and
        ($Mode -ne 'Development' -or $Link.Arguments -eq $arguments)
}

foreach ($dir in @($Desktop, $Programs, $Startup)) {
    if (!$dir -or !(Test-Path -LiteralPath $dir -PathType Container)) { continue }
    $isStartup = $dir -eq $Startup
    $newPath = Join-Path $dir ($currentName + '.lnk')
    $oldLinks = @(
        foreach ($name in $legacyNames) {
            $linkPath = Join-Path $dir ($name + '.lnk')
            if (!(Test-Path -LiteralPath $linkPath -PathType Leaf)) { continue }
            $link = [Spectretta.Shortcut]::new($linkPath)
            if (Test-OwnedLink $link) { $link }
        }
    )
    $hasCurrent = Test-Path -LiteralPath $newPath -PathType Leaf
    $shortcut = [Spectretta.Shortcut]::new($newPath)
    if ($hasCurrent -and !(Test-OwnedLink $shortcut)) {
        if ($oldLinks.Count -or $Mode -eq 'Development') { throw "Shortcut belongs to another installation: $newPath" }
        continue
    }
    if ($Mode -eq 'Uninstall') {
        if ($hasCurrent -and $isStartup) { Remove-Item -LiteralPath $newPath }
    } else {
        $create = $Mode -eq 'Development' -and (!$isStartup -or $Autostart)
        if ($isStartup -and $oldLinks.Count) { $create = $true }
        if ($create -or $hasCurrent) {
            if ($oldLinks.Count -and !$hasCurrent) { $shortcut.Arguments = $oldLinks[0].Arguments }
            if ($Mode -eq 'Development') { $shortcut.Arguments = $arguments }
            $shortcut.TargetPath = $target
            $icon = if ($Mode -eq 'Development') { Join-Path $InstallRoot 'assets\app.ico' } else { $target }
            $shortcut.Save($InstallRoot, $icon, $currentName)
        }
    }
    foreach ($old in $oldLinks) { Remove-Item -LiteralPath $old.FullName }
}
