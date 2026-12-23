// Build the App Store edition. Without App Store credentials this stops at an
// ad hoc signed sandboxed copy for local checks. With them it also creates the
// signed installer package, and --upload sends it to App Store Connect. Upload
// never submits a version for review: the account owner does that by hand.
import { spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appStoreConfiguration, selectIdentity, withKeychain, withoutSigningSecrets } from './macos-signing.mjs';

const BUNDLE = 'release/tauri-macos-app-store/Blincho.app';
const IDENTIFIER = 'com.myeyes.app';
const TARGETS = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' };
// Private API of the website edition. App Store Connect rejects it.
const FORBIDDEN = ['SACLockScreenImmediate', 'PrivateFrameworks'];

function execute(run, command, args, options = {}) {
  const result = run(command, args, { stdio: 'inherit', shell: false, ...options });
  if (result.error || result.status !== 0) throw new Error(`App Store build failed: ${path.basename(command)} ${args[0]}`);
  return result.stdout;
}

/** Entitlements of the distributed application: the sandbox plus the identity from the profile. */
export function distributionEntitlements(base, teamId) {
  return { ...base, 'com.apple.application-identifier': `${teamId}.${IDENTIFIER}`, 'com.apple.developer.team-identifier': teamId };
}

/** Reject a profile for another team, application, platform or purpose before signing with it. */
export function checkProfile(profile, teamId, now = new Date()) {
  const entitlements = profile.Entitlements ?? {};
  if (entitlements['com.apple.application-identifier'] !== `${teamId}.${IDENTIFIER}`) throw new Error('The provisioning profile belongs to another application or team');
  if (!profile.Platform?.includes('OSX') || profile.ProvisionedDevices || profile.ProvisionsAllDevices) throw new Error('The provisioning profile is not a Mac App Store profile');
  if (!(new Date(profile.ExpirationDate) > now)) throw new Error('The provisioning profile has expired');
}

export async function buildApplication({ universal = false, env = process.env, run = spawnSync } = {}) {
  const buildEnv = { ...withoutSigningSecrets(env), TAURI_CONFIG: JSON.stringify(JSON.parse(await readFile('src-tauri/tauri.app-store.json', 'utf8'))) };
  // The interface is the same in both editions. This one adds the camera
  // model, which the website edition downloads after consent.
  await rm('release/app-store-dist', { recursive: true, force: true });
  await cp('dist', 'release/app-store-dist', { recursive: true });
  await cp('camera-model', 'release/app-store-dist/camera-model', { recursive: true });
  // A separate target directory keeps the editions from replacing each other.
  const directory = 'src-tauri/target/app-store';
  const targets = universal ? Object.values(TARGETS) : [TARGETS[process.arch]];
  for (const target of targets) execute(run, 'cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--locked', '--features', 'app-store', '--target-dir', directory, '--target', target], { env: buildEnv });
  const binary = path.join(directory, 'blincho');
  execute(run, '/usr/bin/lipo', ['-create', ...targets.map(target => path.join(directory, target, 'release/blincho')), '-output', binary]);
  const bytes = await readFile(binary);
  const found = FORBIDDEN.filter(name => bytes.includes(name));
  if (found.length) throw new Error(`The App Store binary contains private API: ${found.join(', ')}`);
  execute(run, process.execPath, ['scripts/bundle-tauri-macos.cjs', '--app-store'], { env: buildEnv });
  return BUNDLE;
}

export async function packageApplication(bundle, version, configuration, run = spawnSync) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-app-store-'));
  const output = path.resolve(`release/app-store/Blincho-${version}.pkg`);
  const plist = async (value, file) => {
    await writeFile(file, JSON.stringify(value), { mode: 0o600 });
    execute(run, '/usr/bin/plutil', ['-convert', 'xml1', file]);
  };
  const json = file => JSON.parse(execute(run, '/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { stdio: 'pipe', encoding: 'utf8' }));
  try {
    const profile = path.join(bundle, 'Contents/embedded.provisionprofile');
    await writeFile(profile, Buffer.from(configuration.profile, 'base64'));
    await chmod(profile, 0o644);
    const decoded = path.join(directory, 'profile.plist');
    execute(run, '/usr/bin/security', ['cms', '-D', '-i', profile, '-o', decoded], { stdio: 'ignore' });
    // The profile also holds certificates, which JSON cannot represent.
    execute(run, '/usr/bin/plutil', ['-remove', 'DeveloperCertificates', decoded]);
    run('/usr/bin/plutil', ['-remove', 'DER-Encoded-Profile', decoded], { stdio: 'ignore' });
    for (const key of ['CreationDate', 'ExpirationDate']) {
      const date = execute(run, '/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', decoded], { stdio: 'pipe', encoding: 'utf8' }).trim();
      execute(run, '/usr/bin/plutil', ['-replace', key, '-string', date, decoded]);
    }
    checkProfile(json(decoded), configuration.teamId);
    const entitlements = path.join(directory, 'entitlements.plist');
    await plist(distributionEntitlements(json('src-tauri/entitlements/app-store.plist'), configuration.teamId), entitlements);
    await mkdir(path.dirname(output), { recursive: true });
    await rm(output, { force: true });
    await withKeychain(configuration, async ({ find, keychain }) => {
      const application = selectIdentity(find('codesigning'), configuration.teamId, 'Apple Distribution', '3rd Party Mac Developer Application');
      const installer = selectIdentity(find('basic'), configuration.teamId, '3rd Party Mac Developer Installer', 'Mac Installer Distribution');
      // App Store Connect rejects files that keep the download quarantine flag.
      execute(run, '/usr/bin/xattr', ['-cr', bundle]);
      execute(run, '/usr/bin/codesign', ['--force', '--entitlements', entitlements, '--sign', application, bundle]);
      execute(run, '/usr/bin/codesign', ['--verify', '--strict', '--deep', bundle]);
      execute(run, '/usr/bin/productbuild', ['--component', bundle, '/Applications', '--sign', installer, '--keychain', keychain, output]);
    }, run);
    execute(run, '/usr/sbin/pkgutil', ['--check-signature', output]);
    return output;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

export async function upload(file, configuration, run = spawnSync) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-upload-'));
  try {
    await writeFile(path.join(directory, `AuthKey_${configuration.apiKeyId}.p8`), configuration.apiKey + '\n', { mode: 0o600 });
    const credentials = ['--apiKey', configuration.apiKeyId, '--apiIssuer', configuration.apiIssuer];
    const env = { ...withoutSigningSecrets(process.env), API_PRIVATE_KEYS_DIR: directory };
    for (const action of ['--validate-app', '--upload-app']) execute(run, '/usr/bin/xcrun', ['altool', action, '-f', file, '-t', 'macos', ...credentials], { env });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (process.platform !== 'darwin' || args.some(arg => !['--universal', '--upload'].includes(arg))) throw new Error('Usage on macOS: node scripts/app-store-package.mjs [--universal] [--upload]');
  const configuration = appStoreConfiguration(process.env);
  if (!configuration && args.includes('--upload')) throw new Error('Upload requires App Store credentials');
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const bundle = await buildApplication({ universal: args.includes('--universal') });
  if (!configuration) console.log(`${bundle}: ad hoc signature, for local checks only`);
  else {
    const file = await packageApplication(bundle, version, configuration);
    if (args.includes('--upload')) await upload(file, configuration);
    console.log(file);
  }
}
