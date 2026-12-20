'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FIELD = '$spectrettaDpapiV1';
const ARCHIVE = '$spectrettaConfigArchiveV1';
const PROVIDER_FIELDS = ['apiKey', 'accessToken', 'cookie'];
const PROVIDER_URL_FIELDS = ['baseUrl', 'usageUrl'];

function dpapi(values, operation) {
  if (process.platform !== 'win32') throw new Error('配置凭据需要 Windows 用户级加密');
  // Use stdin so credential bytes never appear in the command line or environment.
  // DPAPI works in both Node and the Electron main process before app.ready.
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Security',
    '$items = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())',
    'foreach ($item in $items) {',
    '  $bytes = [Convert]::FromBase64String($item)',
    '  $scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser',
    '  $result = [System.Security.Cryptography.ProtectedData]::' + operation + '($bytes, $null, $scope)',
    '  [Console]::WriteLine([Convert]::ToBase64String($result))',
    '}',
  ].join('\r\n');
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(executable, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], {
    input: JSON.stringify(values.map((value) => value.toString('base64'))),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const lines = result.stdout?.trim().split(/\r?\n/);
  if (result.error || result.status !== 0 || lines?.length !== values.length || lines.some((line) => !line)) {
    throw new Error('Windows 用户级配置凭据加解密失败');
  }
  return lines.map((line) => Buffer.from(line, 'base64'));
}

function isPrivateProviderUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return !!(url.username || url.password || url.search);
  } catch (_) {
    return false;
  }
}

function credentialSlots(config) {
  const slots = [];
  for (const provider of Array.isArray(config.providers) ? config.providers : []) {
    if (provider && typeof provider === 'object') {
      for (const field of PROVIDER_FIELDS) {
        if (Object.hasOwn(provider, field)) slots.push([provider, field]);
      }
      for (const field of PROVIDER_URL_FIELDS) {
        if (isSealed(provider[field]) || isPrivateProviderUrl(provider[field])) slots.push([provider, field]);
      }
      // Older relay imports derived the display name from the supplied URL, including its query.
      const base = provider.baseUrl;
      const mirrorsPrivateUrl = isPrivateProviderUrl(base) && typeof provider.name === 'string'
        && provider.name.includes(base.replace(/^https?:\/\//i, ''));
      const importedRelayLabel = typeof provider.name === 'string' && provider.name.startsWith('中转站 ')
        && isPrivateProviderUrl('https://' + provider.name.slice('中转站 '.length));
      if (isSealed(provider.name) || mirrorsPrivateUrl || importedRelayLabel) slots.push([provider, 'name']);
    }
  }
  if (config.quips && Object.hasOwn(config.quips, 'apiKey')) slots.push([config.quips, 'apiKey']);
  return slots;
}

function isSealed(value) {
  return value && typeof value === 'object' && Object.hasOwn(value, FIELD);
}

function credentialsChanged(before, after) {
  const entries = (config) => credentialSlots(config)
    .filter(([record, key]) => record[key] != null && record[key] !== '')
    .map(([record, key]) => JSON.stringify([record.id, key, record[key]])).sort();
  return JSON.stringify(entries(before)) !== JSON.stringify(entries(after));
}

class ConfigSecrets {
  constructor() {
    this.encrypted = new Map();
    this.decrypted = new Map();
  }

  transform(config, encrypt) {
    let output = config;
    const pending = [];
    for (const [index, [record, field]] of credentialSlots(config).entries()) {
      const value = record[field];
      const sealed = isSealed(value);
      if (encrypt ? value == null || value === '' || sealed : !sealed) continue;
      if (output === config) output = JSON.parse(JSON.stringify(config));
      const encoded = encrypt ? JSON.stringify(value) : value[FIELD];
      if (typeof encoded !== 'string' || !encoded) throw new Error('配置凭据格式异常');
      const cached = (encrypt ? this.encrypted : this.decrypted).get(encoded);
      pending.push({ index, encoded, cached });
    }
    if (pending.length === 0) return output;
    const missing = pending.filter(({ cached }) => cached === undefined);
    const result = missing.length ? dpapi(missing.map(({ encoded }) => Buffer.from(encoded, encrypt ? 'utf8' : 'base64')),
      encrypt ? 'Protect' : 'Unprotect') : [];
    for (const [index, slot] of missing.entries()) {
      slot.cached = result[index].toString(encrypt ? 'base64' : 'utf8');
      if (this.encrypted.size >= 128) {
        this.encrypted.clear();
        this.decrypted.clear();
      }
      this.encrypted.set(encrypt ? slot.encoded : slot.cached, encrypt ? slot.cached : slot.encoded);
      this.decrypted.set(encrypt ? slot.cached : slot.encoded, encrypt ? slot.encoded : slot.cached);
    }
    const slots = credentialSlots(output);
    for (const { index, cached } of pending) {
      const [record, field] = slots[index];
      try { record[field] = encrypt ? { [FIELD]: cached } : JSON.parse(cached); }
      catch (_) { throw new Error('配置凭据格式异常'); }
    }
    return output;
  }

  archive(bytes) {
    // Base64 framing keeps an empty/corrupt file recoverable byte for byte.
    const payload = Buffer.from(JSON.stringify(bytes.toString('base64')), 'utf8');
    return { [ARCHIVE]: dpapi([payload], 'Protect')[0].toString('base64') };
  }
}

module.exports = { ConfigSecrets, ARCHIVE, credentialsChanged };
