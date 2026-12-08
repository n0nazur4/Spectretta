'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');
const { base } = require('./util');

const STALE_MS = 10 * 60 * 1000;
const PANEL = '在 Antigravity 的 Settings → Models 查看额度';

const READ_MODELS = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$desktop = @(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
if ($desktop.Count -ne 1) { return }
$app = $desktop[0]
$version = $app.MainModule.FileVersionInfo
if ($version.ProductName -ne 'Antigravity' -or $version.CompanyName -notin @('Google','Google LLC')) { return }
Add-Type -AssemblyName UIAutomationTypes,UIAutomationClient
$ae = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
function NamedElement($parent, $name, $controlType) {
  $title = New-Object System.Windows.Automation.PropertyCondition($ae::NameProperty, $name)
  $type = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty, $controlType)
  $condition = New-Object System.Windows.Automation.AndCondition($title, $type)
  $parent.FindFirst($scope::Descendants, $condition)
}
$window = $ae::FromHandle($app.MainWindowHandle)
$settings = NamedElement $window 'Settings' ([System.Windows.Automation.ControlType]::Window)
if ($null -eq $settings) { return }
$signature = Get-AuthenticodeSignature -LiteralPath $app.Path
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Google LLC') { return }
# Only the account button inside Settings identifies the account whose panel is visible.
$pictureType = New-Object System.Windows.Automation.PropertyCondition($ae::ControlTypeProperty,[System.Windows.Automation.ControlType]::Image)
$accounts = @(
  foreach ($image in $settings.FindAll($scope::Descendants, $pictureType)) {
    $button = $walker.GetParent($image)
    if ($null -eq $button -or $button.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button) { continue }
    if ($button.Current.Name -match '[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}') { $Matches[0].ToLowerInvariant() }
  }
) | Sort-Object -Unique
if (@($accounts).Count -ne 1) { '{"reason":"account-unverified"}'; return }
$hash = [Security.Cryptography.SHA256]::Create()
try { $accountKey = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$accounts))).Replace('-','').ToLowerInvariant() }
finally { $hash.Dispose() }
$refresh = NamedElement $settings 'Refresh quota and credits data' ([System.Windows.Automation.ControlType]::Button)
$pools = @{}
if ($null -ne $refresh) {
  foreach ($heading in @('Gemini Models', 'Claude and GPT models')) {
    $row = NamedElement $settings $heading ([System.Windows.Automation.ControlType]::Text)
    if ($null -eq $row) { continue }
    $entries = @()
    for ($n = 0; $n -lt 12; $n++) {
      $row = $walker.GetNextSibling($row)
      if ($null -eq $row -or $row.Current.ControlType -ne [System.Windows.Automation.ControlType]::Text) { break }
      $name = $row.Current.Name
      if ($name.Length -gt 240 -or $name -notmatch '^(?:Weekly Limit Remaining|Five Hour Limit Remaining|\d{1,3}(?:\.\d+)?%|(?:You have |Your |This |Quota |Limit |Resets? |Refresh).*)$') { break }
      $entries += $name
    }
    $pools[$heading] = $entries
  }
}
@{ accountKey = $accountKey; pools = $pools } | ConvertTo-Json -Depth 4 -Compress`;

function runSystemPowerShell(script) {
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  // Electron may inherit PowerShell 7 modules. Windows PowerShell 5.1 must load its own signature and UIA commands.
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'psmodulepath') delete env[key];
  }
  env.PSModulePath = path.join(path.dirname(exe), 'Modules');
  return new Promise((resolve, reject) => {
    execFile(exe, args, { env, windowsHide: true, encoding: 'utf8', timeout: 9000, maxBuffer: 32 * 1024 }, (error, output) => {
      if (error) reject(error);
      else resolve(output.trim());
    });
  });
}
async function readModels() {
  if (process.platform !== 'win32') return null;
  const output = await runSystemPowerShell(READ_MODELS);
  return output ? JSON.parse(output) : null;
}

const POOLS = [
  ['Gemini Models', 'gemini', 'Gemini'],
  ['Claude and GPT models', 'claude-gpt', 'Claude / GPT'],
];
const PERIODS = new Map([
  ['Weekly Limit Remaining', { period: 'weekly', label: '七天', minutes: 10080 }],
  ['Five Hour Limit Remaining', { period: '5h', label: '五小时', minutes: 300 }],
]);
const UNIT_SECONDS = { day: 86400, hour: 3600, minute: 60, second: 1 };
function countdown(text) {
  const suffix = /(?:refresh|reset)(?:es)? in (.+?)\.?$/i.exec(text);
  if (!suffix || !/^\d+ (?:days?|hours?|minutes?|seconds?)(?:(?:,\s*|\s+and\s+)\d+ (?:days?|hours?|minutes?|seconds?))*$/i.test(suffix[1])) return null;
  let seconds = 0, precision;
  for (const match of suffix[1].toLowerCase().matchAll(/(\d+) (day|hour|minute|second)s?/g)) {
    precision = UNIT_SECONDS[match[2]];
    seconds += Number(match[1]) * precision;
  }
  return { seconds, precision };
}

function windowSignature(windows) {
  return JSON.stringify(windows.map(w => [w.key, w.remainingPercent, w.resetsAt]));
}

function parseWindows(pools, now, previous) {
  const windows = [];
  for (const [heading, pool, name] of POOLS) {
    const rows = pools?.[heading];
    if (!Array.isArray(rows)) continue;
    let current = null, resetText = '';
    for (const text of rows) {
      if (PERIODS.has(text)) {
        current = PERIODS.get(text);
        resetText = '';
      } else if (current && typeof text === 'string') {
        const percentage = /^(\d{1,3}(?:\.\d+)?)%$/.exec(text);
        if (!percentage) { resetText = text; continue; }
        const remaining = Number(percentage[1]);
        const key = pool + '-' + current.period;
        if (remaining <= 100 && !windows.some(w => w.key === key)) {
          const eta = countdown(resetText);
          let resetsAt = eta ? Math.floor(now / 1000) + eta.seconds : null;
          const earlier = previous?.windows.find(w => w.key === key);
          // A static panel or a ticking rounded countdown still refers to the same reset.
          if (eta && earlier?.resetsAt && (earlier.resetInSeconds === eta.seconds || Math.abs(earlier.resetsAt - resetsAt) < eta.precision)) resetsAt = earlier.resetsAt;
          windows.push({ key, pool, period: current.period, windowMinutes: current.minutes, label: name + ' · ' + current.label,
            remainingPercent: remaining, usedPercent: 100 - remaining, exhausted: remaining <= 1, resetsAt, resetInSeconds: eta?.seconds ?? null });
        }
        current = null;
      }
    }
  }
  return windows;
}

// One bounded read for the active desktop account, shared across simultaneous refreshes.
function createProvider(read = readModels, clock = Date.now) {
  let inFlight, sample, retryAt = 0, previous;
  async function observe() {
    if (clock() >= retryAt) {
      if (!inFlight) {
        inFlight = Promise.resolve().then(read).catch(() => ({ reason: 'read-failed' })).then(value => {
          sample = value;
          retryAt = clock() + (Object.keys(value?.pools || {}).length ? 45000 : 10000);
        }).finally(() => { inFlight = null; });
      }
      await inFlight;
    }
    return sample;
  }
  return async function fetchSnapshot(provider, ctx = {}) {
    const data = await observe();
    const now = clock();
    const s = { ...base(provider), kind: 'window', source: 'local', at: now };
    const accountKey = /^[a-f0-9]{64}$/.test(data?.accountKey || '') ? data.accountKey : null;
    if (accountKey && previous?.accountKey !== accountKey) {
      const last = ctx.previousSnapshot;
      previous = last?.ok && last.accountKey === accountKey && Number.isFinite(last.at) && last.at <= now && Array.isArray(last.windows)
        ? { accountKey, at: last.at, windows: last.windows, signature: windowSignature(last.windows) } : null;
    }
    const windows = accountKey ? parseWindows(data.pools, now, previous) : [];
    if (!windows.length) {
      const reason = data?.reason || (accountKey ? 'models-closed' : 'panel-closed');
      s.unconfigured = true;
      s.error = reason === 'read-failed' ? 'Antigravity 额度面板读取失败' : PANEL;
      s.extra.reason = reason;
      s.accountKey = accountKey;
      s.discardPrevious = reason === 'account-unverified';
      if (s.discardPrevious) previous = null;
      return s;
    }
    // Stable observedAt for unchanged values, including when the dashboard stays open indefinitely.
    const signature = windowSignature(windows);
    const at = previous?.signature === signature ? previous.at : now;
    previous = { accountKey, signature, at, windows };
    s.ok = true;
    s.accountKey = accountKey;
    s.at = at;
    s.stale = now - at >= STALE_MS;
    s.windows = windows;
    return s;
  };
}

module.exports = { fetchSnapshot: createProvider(), createProvider, STALE_MS, runSystemPowerShell };
