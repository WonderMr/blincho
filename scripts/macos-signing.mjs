import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const TEAM = 'APPLE_TEAM_ID';
const SECRETS = {
  certificate: 'APPLE_CERTIFICATE_P12_BASE64',
  certificatePassword: 'APPLE_CERTIFICATE_PASSWORD',
  apiKey: 'APPLE_API_KEY_P8',
  apiKeyId: 'APPLE_API_KEY_ID',
  apiIssuer: 'APPLE_API_ISSUER_ID',
};

// The team ID is public and permanent: installed copies accept updates only
// from the team that signed them. Setting it makes signing mandatory, so an
// expired or missing secret stops a release instead of publishing it unsigned.
export function signingConfiguration(env) {
  const value = name => (env[name] || '').trim();
  const present = Object.values(SECRETS).filter(value);
  const teamId = value(TEAM);
  if (!teamId) {
    if (present.length) throw new Error(`macOS signing requires the ${TEAM} variable`);
    return null;
  }
  const missing = Object.values(SECRETS).filter(name => !value(name));
  if (missing.length) throw new Error(`macOS signing is missing: ${missing.join(', ')}`);
  const configuration = { teamId, ...Object.fromEntries(Object.entries(SECRETS).map(([key, name]) => [key, value(name)])) };
  // Spaces may belong to a password. Only a line break added by a shell does not.
  configuration.certificatePassword = env[SECRETS.certificatePassword].replace(/\r?\n$/, '');
  const invalid = [
    [TEAM, /^[A-Z0-9]{10}$/.test(teamId)],
    [SECRETS.certificate, /^[A-Za-z0-9+/\s]+={0,2}$/.test(configuration.certificate)],
    [SECRETS.apiKey, /^-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----$/.test(configuration.apiKey)],
    [SECRETS.apiKeyId, /^[A-Z0-9]{10}$/.test(configuration.apiKeyId)],
    [SECRETS.apiIssuer, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(configuration.apiIssuer)],
  ].filter(([, valid]) => !valid).map(([name]) => name);
  if (invalid.length) throw new Error(`macOS signing has an invalid format: ${invalid.join(', ')}`);
  return configuration;
}

/** Keep credentials away from build scripts of third-party dependencies. */
export function withoutSigningSecrets(env) {
  const names = new Set(Object.values(SECRETS));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !names.has(name)));
}

// Errors name the tool only: arguments and some tool output contain secrets.
function invoke(run, command, args) {
  const result = run(command, args, { encoding: 'utf8', shell: false });
  if (result.error || result.status !== 0) throw new Error(`macOS signing failed: ${command} ${args[0]}`);
  return result.stdout || '';
}

export function selectIdentity(output, teamId) {
  const identities = new Map([...output.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"Developer ID Application: .+ \(([A-Z0-9]{10})\)"\s*$/gm)].map(match => [match[1], match[2]]));
  const matching = [...identities].filter(([, team]) => team === teamId);
  if (matching.length !== 1) throw new Error(`Expected one valid Developer ID Application identity for ${teamId}, found ${matching.length}. Check that the certificate has not expired and that the .p12 includes its private key`);
  return matching[0][0];
}

/** Run `action(identity)` while the certificate is in a temporary keychain. */
export async function withSigningIdentity(configuration, action, run = spawnSync) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-signing-'));
  const keychain = path.join(directory, 'signing.keychain-db');
  const certificate = path.join(directory, 'certificate.p12');
  const password = randomBytes(32).toString('hex');
  const security = (...args) => invoke(run, '/usr/bin/security', args);
  // codesign finds identities through the user's search list.
  const previous = [...security('list-keychains', '-d', 'user').matchAll(/^\s*"(.+)"\s*$/gm)].map(match => match[1]);
  try {
    await writeFile(certificate, Buffer.from(configuration.certificate, 'base64'), { mode: 0o600 });
    security('create-keychain', '-p', password, keychain);
    security('set-keychain-settings', '-lut', '3600', keychain);
    security('unlock-keychain', '-p', password, keychain);
    security('import', certificate, '-k', keychain, '-f', 'pkcs12', '-P', configuration.certificatePassword, '-T', '/usr/bin/codesign');
    await rm(certificate, { force: true });
    security('set-key-partition-list', '-S', 'apple-tool:,apple:', '-s', '-k', password, keychain);
    security('list-keychains', '-d', 'user', '-s', keychain, ...previous);
    return await action(selectIdentity(security('find-identity', '-v', '-p', 'codesigning', keychain), configuration.teamId));
  } finally {
    run('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', ...previous], { stdio: 'ignore' });
    run('/usr/bin/security', ['delete-keychain', keychain], { stdio: 'ignore' });
    await rm(directory, { recursive: true, force: true });
  }
}

/** Submit the signed bundle to Apple, wait for acceptance and staple the ticket. */
export async function notarize(bundle, configuration, run = spawnSync) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-notary-'));
  try {
    const key = path.join(directory, 'key.p8');
    const archive = path.join(directory, 'Blincho.zip');
    await writeFile(key, configuration.apiKey + '\n', { mode: 0o600 });
    invoke(run, '/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, archive]);
    const credentials = ['--key', key, '--key-id', configuration.apiKeyId, '--issuer', configuration.apiIssuer];
    const notarytool = args => run('/usr/bin/xcrun', ['notarytool', ...args], { encoding: 'utf8', shell: false });
    const submission = notarytool(['submit', archive, ...credentials, '--wait', '--timeout', '30m', '--output-format', 'json']);
    let result = {};
    try { result = JSON.parse(submission.stdout); } catch {}
    const id = /^[0-9a-f-]{36}$/i.test(result.id) ? result.id : null;
    if (submission.error || submission.status !== 0 || result.status !== 'Accepted') {
      // The log lists rejected files and reasons, without credentials.
      const log = id ? notarytool(['log', id, ...credentials]).stdout : submission.stderr;
      throw new Error(`Apple did not accept the notarization (submission ${id ?? 'not created'}, status ${result.status ?? 'unknown'})\n${log || ''}`);
    }
    invoke(run, '/usr/bin/xcrun', ['stapler', 'staple', bundle]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}
