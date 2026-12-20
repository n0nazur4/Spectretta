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

if ($Mode -eq 'Stop') {
    $processNames = @($currentName) + $legacyNames
    foreach ($exe in $ownedTargets) {
        $buffer = New-Object Text.StringBuilder 32768
        $length = [Spectretta.InstallPaths]::GetShortPathName($exe, $buffer, $buffer.Capacity)
        if ($length -and $length -lt $buffer.Capacity) {
            $processNames += [IO.Path]::GetFileNameWithoutExtension($buffer.ToString())
        }
    }
    # Match both name and full executable path; other installations can keep running.
    foreach ($process in Get-Process -Name $processNames -ErrorAction SilentlyContinue) {
        if (Test-OwnedTarget $process.Path) {
            try {
                [void]$process.CloseMainWindow()
                if (!$process.WaitForExit(1500)) { $process.Kill(); $process.WaitForExit(5000) | Out-Null }
            } catch {
                if (!$process.HasExited) { throw }
            }
        }
    }
    foreach ($process in Get-Process -Name $processNames -ErrorAction SilentlyContinue) {
        if (Test-OwnedTarget $process.Path) { throw 'Exit the running application before continuing.' }
    }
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
