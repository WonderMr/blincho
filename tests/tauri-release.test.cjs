const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, writeFile, rm, stat } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const os = require('node:os');

async function runMacBundler({ arch = 'arm64', debug = false, target, args, missingInput, env = {} } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-tauri-bundle-'));
  try {
    await mkdir(path.join(directory, 'scripts'));
    await writeFile(path.join(directory, 'scripts/bundle-tauri-macos.cjs'), await readFile(path.join(__dirname, '../scripts/bundle-tauri-macos.cjs')));
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ version: '1.5.0' }));
    await mkdir(path.join(directory, 'assets'));
    if (missingInput !== 'icon') await writeFile(path.join(directory, 'assets/icon.icns'), 'synthetic icon');
    await mkdir(path.join(directory, 'src-tauri/entitlements'), { recursive: true });
    if (missingInput !== 'entitlements') await writeFile(path.join(directory, 'src-tauri/entitlements/developer-id.plist'), 'synthetic entitlements');
    for (const profile of ['debug', 'release']) {
      for (const rustTarget of [null, 'aarch64-apple-darwin', 'x86_64-apple-darwin']) {
        const binary = path.join(directory, 'src-tauri/target', ...(rustTarget ? [rustTarget] : []), profile, 'blincho');
        await mkdir(path.dirname(binary), { recursive: true });
        if (missingInput !== 'binary') await writeFile(binary, `${rustTarget || 'host'}-${profile}`);
      }
      const bundle = path.join(directory, profile === 'debug' ? 'release/tauri-macos-debug' : 'release/tauri-macos', 'Blincho.app');
      await mkdir(path.join(bundle, 'Contents/Resources/nested'), { recursive: true });
      await writeFile(path.join(bundle, 'Contents/Resources/nested/stale.txt'), 'healthy previous bundle');
      await writeFile(path.join(path.dirname(bundle), 'keep.txt'), 'owned output sibling');
    }
    await mkdir(path.join(directory, 'unowned'));
    await writeFile(path.join(directory, 'unowned/keep.txt'), 'unowned sentinel');
    const mock = path.join(directory, 'mock-native.cjs');
    await writeFile(mock, `
      const fs = require('node:fs');
      const originalChmod = fs.chmodSync;
      fs.chmodSync = (filename, mode) => {
        fs.appendFileSync('chmod.jsonl', JSON.stringify(mode) + '\\n');
        return originalChmod(filename, mode);
      };
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      Object.defineProperty(process, 'arch', { value: ${JSON.stringify(arch)} });
      require('node:child_process').execFileSync = (command, args) => {
        if (command !== '/usr/bin/codesign') throw new Error('Unexpected native command');
        fs.appendFileSync('calls.jsonl', JSON.stringify([command, args]) + '\\n');
      };
    `);
    const options = args || [...(debug ? ['--debug'] : []), ...(target ? ['--target', target] : [])];
    const result = spawnSync(process.execPath, ['--require', mock, path.join(directory, 'scripts/bundle-tauri-macos.cjs'), ...options], { cwd: directory, encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...env } });
    if (result.error) throw result.error;
    const bundle = path.join(directory, debug ? 'release/tauri-macos-debug' : 'release/tauri-macos', 'Blincho.app');
    const readOptional = filename => readFile(filename, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const calls = (await readOptional(path.join(directory, 'calls.jsonl')) || '').trim().split('\n').filter(Boolean).map(JSON.parse);
    const chmodModes = (await readOptional(path.join(directory, 'chmod.jsonl')) || '').trim().split('\n').filter(Boolean).map(JSON.parse);
    const executable = path.join(bundle, 'Contents/MacOS/blincho');
    return {
      ...result, calls, chmodModes, copied: await readOptional(executable),
      executableMode: await stat(executable).then(value => value.mode & 0o777).catch(error => { if (error.code === 'ENOENT') return null; throw error; }),
      metadata: await readOptional(path.join(bundle, 'Contents/Resources/blincho-runtime.json')).then(value => value && JSON.parse(value)),
      stale: await readOptional(path.join(bundle, 'Contents/Resources/nested/stale.txt')),
      sibling: await readOptional(path.join(path.dirname(bundle), 'keep.txt')),
      otherBundle: await readOptional(path.join(directory, debug ? 'release/tauri-macos' : 'release/tauri-macos-debug', 'Blincho.app/Contents/Resources/nested/stale.txt')),
      unowned: await readOptional(path.join(directory, 'unowned/keep.txt')),
    };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('local release and debug bundling removes stale app files while keeping sibling outputs and host Cargo paths', async t => {
  for (const debug of [false, true]) await t.test(debug ? 'debug' : 'release', async () => {
    const result = await runMacBundler({ debug });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.copied, `host-${debug ? 'debug' : 'release'}`);
    assert.deepEqual(result.chmodModes, [0o755]);
    if (process.platform !== 'win32') assert.equal(result.executableMode, 0o755);
    assert.equal(result.stale, null);
    assert.equal(result.sibling, 'owned output sibling');
    assert.equal(result.otherBundle, 'healthy previous bundle');
    assert.equal(result.unowned, 'unowned sentinel');
    assert.equal(result.metadata.arch, 'arm64');
    assert.deepEqual(result.calls.map(([, args]) => args.slice(0, -1)), [['--force', '--sign', '-'], ['--verify', '--strict']]);
  });
});

test('Developer ID bundling signs with the hardened runtime and declares an installable package', async () => {
  const identity = 'A1'.repeat(20);
  const env = { BLINCHO_MACOS_SIGN_IDENTITY: identity };
  const result = await runMacBundler({ args: ['--target', 'aarch64-apple-darwin', '--developer-id'], env });
  assert.equal(result.status, 0, result.stderr);
  const { tauriMacMetadata } = await import('../scripts/update-package.mjs');
  assert.deepEqual(result.metadata, tauriMacMetadata('1.5.0', 'arm64', true));
  assert.deepEqual(result.metadata.packageType, 'tauri-mac-signed');
  const [sign, verify] = result.calls.map(([, args]) => args.slice(0, -1));
  assert.ok(sign[5].endsWith(path.join('src-tauri', 'entitlements', 'developer-id.plist')));
  assert.deepEqual(sign.toSpliced(5, 1), ['--force', '--options', 'runtime', '--timestamp', '--entitlements', '--sign', identity]);
  assert.deepEqual(verify, ['--verify', '--strict']);
  // The identity alone changes nothing: local builds stay ad hoc signed.
  const local = await runMacBundler({ env });
  assert.deepEqual(local.metadata, tauriMacMetadata('1.5.0', 'arm64'));
  assert.deepEqual(local.calls[0][1].slice(0, -1), ['--force', '--sign', '-']);
});

test('explicit native Rust targets bundle the matching Cargo output for each profile', async t => {
  for (const [arch, target] of [['arm64', 'aarch64-apple-darwin'], ['x64', 'x86_64-apple-darwin']]) {
    for (const debug of [false, true]) await t.test(`${arch}/${debug ? 'debug' : 'release'}`, async () => {
      const result = await runMacBundler({ arch, target, debug });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.copied, `${target}-${debug ? 'debug' : 'release'}`);
      assert.equal(result.metadata.arch, arch);
      assert.equal(result.stale, null);
    });
  }
});

test('invalid bundle targets or missing inputs preserve the previous app and unowned files', async t => {
  for (const [name, options, expected] of [
    ['different architecture', { target: 'x86_64-apple-darwin' }, /Invalid native macOS Rust target/],
    ['unsupported target', { target: 'aarch64-unknown-linux-gnu' }, /Invalid native macOS Rust target/],
    ['path traversal', { target: '../../unowned' }, /Invalid native macOS Rust target/],
    ['missing target value', { args: ['--target'] }, /Invalid native macOS Rust target/],
    ['unknown argument', { args: ['--output', '../../unowned'] }, /Invalid macOS bundle arguments/],
    ['missing release binary', { missingInput: 'binary' }, /ENOENT/],
    ['missing debug binary', { debug: true, missingInput: 'binary' }, /ENOENT/],
    ['missing icon', { missingInput: 'icon' }, /ENOENT/],
    ['missing entitlements', { args: ['--developer-id'], env: { BLINCHO_MACOS_SIGN_IDENTITY: 'A1'.repeat(20) }, missingInput: 'entitlements' }, /ENOENT/],
    ['missing identity', { args: ['--developer-id'], env: { BLINCHO_MACOS_SIGN_IDENTITY: '' } }, /Invalid Developer ID signing identity/],
    ['ad hoc identity', { args: ['--developer-id'], env: { BLINCHO_MACOS_SIGN_IDENTITY: '-' } }, /Invalid Developer ID signing identity/],
  ]) await t.test(name, async () => {
    const result = await runMacBundler(options);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.deepEqual(result.calls, []);
    assert.equal(result.stale, 'healthy previous bundle');
    assert.equal(result.sibling, 'owned output sibling');
    assert.equal(result.otherBundle, 'healthy previous bundle');
    assert.equal(result.unowned, 'unowned sentinel');
  });
});

const TEAM = 'A123456789';
const IDENTITY = 'B2'.repeat(20);
const signingEnvironment = {
  APPLE_TEAM_ID: TEAM,
  APPLE_CERTIFICATE_P12_BASE64: Buffer.from('synthetic certificate').toString('base64'),
  APPLE_CERTIFICATE_PASSWORD: 'synthetic password',
  APPLE_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\nc3ludGhldGlj\n-----END PRIVATE KEY-----',
  APPLE_API_KEY_ID: 'KEY1234567',
  APPLE_API_ISSUER_ID: '01234567-89ab-cdef-0123-456789abcdef',
};
const developerSignature = `Identifier=com.myeyes.app
CodeDirectory v=20500 size=16383 flags=0x10000(runtime) hashes=501+7 location=embedded
Authority=Developer ID Application: Fixture (${TEAM})
Timestamp=22 Dec 2026 at 10:00:00
TeamIdentifier=${TEAM}
`;

async function runMacPackager(arch, scenario = {}) {
  const version = scenario.version || '1.5.0';
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-tauri-package-'));
  try {
    await mkdir(path.join(directory, 'src-tauri'));
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'blincho', version }));
    await writeFile(path.join(directory, 'package-lock.json'), JSON.stringify({ version, packages: { '': { version } } }));
    await writeFile(path.join(directory, 'src-tauri/tauri.conf.json'), JSON.stringify({ identifier: 'com.myeyes.app', productName: 'Blincho', version, ...scenario.config }));
    const oldBundleFile = path.join(directory, 'release/tauri-macos/Blincho.app/Contents/Resources/old-bundle.txt');
    await mkdir(path.dirname(oldBundleFile), { recursive: true });
    await writeFile(oldBundleFile, 'healthy previous bundle');
    const mock = path.join(directory, 'mock-native.mjs');
    await writeFile(mock, `
      import fs from 'node:fs';
      import path from 'node:path';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      const arch = ${JSON.stringify(arch)};
      const version = ${JSON.stringify(version)};
      const scenario = ${JSON.stringify(scenario)};
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      Object.defineProperty(process, 'arch', { value: arch });
      const bundle = path.resolve('release/tauri-macos/Blincho.app');
      const executable = path.join(bundle, 'Contents/MacOS/blincho');
      const originalLstat = fs.promises.lstat;
      // Model macOS mode bits only for this synthetic executable. Windows cannot store them.
      fs.promises.lstat = async (...args) => {
        const result = await originalLstat(...args);
        if (path.resolve(args[0]) === executable) result.mode = (result.mode & ~0o777) | (scenario.executableMode ?? 0o755);
        return result;
      };
      const metadata = { schemaVersion: 1, runtime: 'tauri', platform: 'darwin', arch, version, identifier: 'com.myeyes.app', packageType: scenario.signed ? 'tauri-mac-signed' : 'manual', signed: Boolean(scenario.signed), notarized: Boolean(scenario.signed), updaterConfig: Boolean(scenario.signed), ...scenario.metadata };
      childProcess.spawnSync = (command, args, options) => {
        fs.appendFileSync('calls.jsonl', JSON.stringify([command, args]) + '\\n');
        // Children other than Apple's tools must not inherit any credential.
        if (command === 'cargo' || command === process.execPath) fs.appendFileSync('environment.jsonl', JSON.stringify(options.env) + '\\n');
        if (command === '/usr/bin/security') return { status: scenario.failedCommand === args[0] ? 1 : 0, stdout: args[0] === 'find-identity' ? scenario.identities : args.length === 3 ? '    "/Users/runner/Library/Keychains/login.keychain-db"\\n' : '' };
        if (command === '/usr/bin/xcrun') {
          if (args[1] === 'submit') return { status: 0, stdout: JSON.stringify({ id: '01234567-89ab-cdef-0123-456789abcdef', status: scenario.notarization || 'Accepted' }) };
          if (args[1] === 'log') return { status: 0, stdout: 'The signature does not include a secure timestamp.' };
          return { status: scenario.failedCommand === args[1] ? 1 : 0 };
        }
        if (command === '/bin/sh') return { status: 0, stdout: scenario.entitlements || '{"com.apple.security.device.camera":true}' };
        if (command === '/usr/sbin/spctl') return { status: 0, stderr: 'Blincho.app: accepted\\nsource=' + (scenario.assessment || 'Notarized Developer ID') + '\\n' };
        if (command === 'cargo') return { status: scenario.cargoFailed ? 1 : 0 };
        if (command === process.execPath && args[0] === 'scripts/bundle-tauri-macos.cjs') {
          fs.rmSync(bundle, { recursive: true, force: true });
          for (const dir of ['MacOS', 'Resources']) fs.mkdirSync(path.join(bundle, 'Contents', dir), { recursive: true });
          fs.writeFileSync(path.join(bundle, 'Contents/Info.plist'), 'synthetic plist');
          fs.writeFileSync(path.join(bundle, 'Contents/MacOS/blincho'), 'synthetic native executable', { mode: 0o755 });
          if (!scenario.missingMetadata) fs.writeFileSync(path.join(bundle, 'Contents/Resources/blincho-runtime.json'), JSON.stringify(metadata));
          return { status: 0 };
        }
        if (command === '/usr/bin/plutil') return { status: 0, stdout: JSON.stringify({ CFBundleIdentifier: 'com.myeyes.app', CFBundleName: 'Blincho', CFBundleDisplayName: 'Blincho', CFBundleExecutable: 'blincho', CFBundlePackageType: 'APPL', CFBundleShortVersionString: version, CFBundleVersion: version, ...scenario.plist }) };
        if (command === '/usr/bin/lipo') return { status: 0, stdout: scenario.binaryArch || (arch === 'x64' ? 'x86_64' : 'arm64') };
        if (command === '/usr/bin/codesign') return { status: scenario.signatureFailed ? 1 : 0, stderr: scenario.signature || 'Signature=adhoc\\nTeamIdentifier=not set\\n' };
        if (command === '/usr/bin/ditto') {
          fs.writeFileSync(args.at(-1), 'synthetic zip bytes for ' + arch);
          return { status: 0 };
        }
        throw new Error('Unexpected native command: ' + command);
      };
      syncBuiltinESMExports();
    `);
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, path.resolve(__dirname, '../scripts/release-package.mjs'), 'macos', arch], {
      cwd: directory, encoding: 'utf8', timeout: 30_000, env: { ...process.env, RELEASE_TAG: `v${version}`, RUST_TARGET: scenario.rustTarget ?? '', ...scenario.env },
    });
    if (result.error) throw result.error;
    const calls = (await readFile(path.join(directory, 'calls.jsonl'), 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; })).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const environments = (await readFile(path.join(directory, 'environment.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const receiptPath = path.join(directory, `release-upload/Blincho-${version}-updates-darwin-${arch}.json`);
    const receipt = await readFile(receiptPath, 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const bytes = await readFile(path.join(directory, `release-upload/Blincho-${version}-macos-${arch}.zip`)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const packages = receipt && await Promise.all(receipt.artifacts.map(async artifact => ({ artifact, bytes: await readFile(path.join(directory, 'release-upload', artifact.name)) })));
    const previousBundle = await readFile(oldBundleFile, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    return { ...result, calls, environments, receipt, bytes, packages, previousBundle };
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test('macOS packaging builds locked current Cargo sources and publishes canonical manual Tauri receipts', async t => {
  const { validateReceipt } = await import('../scripts/release-lib.mjs');
  const { createHash } = require('node:crypto');
  for (const arch of ['x64', 'arm64']) await t.test(arch, async () => {
    const rustTarget = arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    const result = await runMacPackager(arch, { rustTarget });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.calls[0], ['cargo', ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--locked', '--target', rustTarget]]);
    assert.deepEqual(result.calls[1], [process.execPath, ['scripts/bundle-tauri-macos.cjs', '--target', rustTarget]]);
    assert.equal(result.calls.at(-1)[0], '/usr/bin/ditto');
    assert.deepEqual(result.calls.at(-1)[1].slice(0, 4), ['-c', '-k', '--sequesterRsrc', '--keepParent']);
    assert.equal(result.calls.at(-1)[1].length, 6);
    assert.ok(result.calls.at(-1)[1][4].endsWith(path.sep + path.join('release', 'tauri-macos', 'Blincho.app')));
    assert.equal(result.receipt.runtime, 'tauri');
    validateReceipt(result.receipt, '1.5.0');
    const artifact = result.receipt.artifacts[0];
    assert.equal(artifact.name, `Blincho-1.5.0-macos-${arch}.zip`);
    assert.equal(artifact.packageType, 'manual');
    assert.equal(artifact.updaterConfig, false);
    assert.equal(artifact.bundleVerified, true);
    assert.equal(artifact.signed, false);
    assert.equal(artifact.notarized, false);
    assert.equal(artifact.size, result.bytes.length);
    assert.equal(artifact.sha256, createHash('sha256').update(result.bytes).digest('hex'));
    assert.equal(artifact.sha512, createHash('sha512').update(result.bytes).digest('base64'));
  });
});

const signedScenario = { version: '1.11.0', signed: true, env: signingEnvironment, signature: developerSignature, identities: `  1) ${IDENTITY} "Developer ID Application: Fixture (${TEAM})"\n     1 valid identities found\n` };

test('configured credentials produce a signed, notarized and stapled archive that clients can install', async t => {
  const { artifactNames, validateReceipt } = await import('../scripts/release-lib.mjs');
  for (const arch of ['arm64', 'x64']) await t.test(arch, async () => {
    const result = await runMacPackager(arch, signedScenario);
    assert.equal(result.status, 0, result.stderr);
    validateReceipt(result.receipt, '1.11.0');
    assert.deepEqual(result.receipt.artifacts.map(item => item.name), artifactNames('1.11.0', 'macos', arch, 'zip'));
    for (const item of result.receipt.artifacts) assert.deepEqual([item.packageType, item.signed, item.notarized, item.updaterConfig], ['tauri-mac-signed', true, true, true]);
    const steps = result.calls.map(([command, args]) => command === '/usr/bin/xcrun' ? args[1] : command === '/usr/bin/security' ? args[0] : command === process.execPath ? 'bundle' : path.basename(command));
    const order = ['cargo', 'import', 'bundle', 'delete-keychain', 'submit', 'staple', 'validate', 'spctl', 'ditto'].map(step => steps.lastIndexOf(step));
    assert.deepEqual(order, order.toSorted((a, b) => a - b), steps.join(' '));
    assert.ok(order.every(index => index >= 0));
    assert.deepEqual(result.calls[steps.indexOf('bundle')][1].slice(-1), ['--developer-id']);
    assert.equal(result.environments.length, 2);
    assert.equal(result.environments[0].BLINCHO_MACOS_SIGN_IDENTITY, undefined);
    assert.equal(result.environments[1].BLINCHO_MACOS_SIGN_IDENTITY, IDENTITY);
    const secrets = Object.entries(signingEnvironment).filter(([name]) => name !== 'APPLE_TEAM_ID');
    for (const environment of result.environments) for (const [name] of secrets) assert.equal(environment[name], undefined, name);
    for (const [, value] of secrets) assert.ok(!(result.stdout + result.stderr).includes(value));
  });
});

test('incomplete or rejected signing never falls back to an unsigned package', async t => {
  const without = name => ({ ...signingEnvironment, [name]: '' });
  const cases = [
    ['missing secret', { env: without('APPLE_API_KEY_P8') }, /macOS signing is missing: APPLE_API_KEY_P8/],
    ['missing team variable', { env: without('APPLE_TEAM_ID') }, /requires the APPLE_TEAM_ID variable/],
    ['malformed key', { env: { ...signingEnvironment, APPLE_API_KEY_P8: 'not a key' } }, /invalid format: APPLE_API_KEY_P8/],
    ['rejected password', { failedCommand: 'import' }, /signing failed: \/usr\/bin\/security import/],
    ['expired certificate', { identities: '     0 valid identities found\n' }, /Expected one valid Developer ID Application identity for A123456789, found 0/],
    ['other team', { identities: `  1) ${IDENTITY} "Developer ID Application: Other (Z123456789)"\n` }, /found 0/],
    ['development certificate', { identities: `  1) ${IDENTITY} "Apple Development: Fixture (${TEAM})"\n` }, /found 0/],
    ['rejected notarization', { notarization: 'Invalid' }, /status Invalid\)[\s\S]*secure timestamp/],
    ['notarization still running', { notarization: 'In Progress' }, /status In Progress/],
    ['missing ticket', { failedCommand: 'staple' }, /xcrun stapler/],
    ['ad hoc result', { signature: 'Signature=adhoc\nTeamIdentifier=not set\n' }, /requires a timestamped Developer ID signature/],
    ['no hardened runtime', { signature: developerSignature.replace('0x10000(runtime)', '0x0(none)') }, /hardened runtime/],
    ['no timestamp', { signature: developerSignature.replace(/^Timestamp.*\n/m, '') }, /timestamped/],
    ['signature from another team', { signature: developerSignature.replaceAll(TEAM, 'Z123456789') }, /requires a timestamped Developer ID/],
    ['extra entitlement', { entitlements: '{"com.apple.security.device.camera":true,"com.apple.security.get-task-allow":true}' }, /unexpected entitlements/],
    ['Gatekeeper assessment', { assessment: 'Unnotarized Developer ID' }, /Gatekeeper does not accept/],
    ['unsigned metadata', { metadata: { signed: false } }, /metadata does not match/],
  ];
  for (const [name, scenario, expected] of cases) await t.test(name, async () => {
    const result = await runMacPackager('arm64', { ...signedScenario, ...scenario });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(result.receipt, null);
    assert.equal(result.bytes, null);
    assert.ok(!result.stderr.includes('synthetic password'));
    const created = result.calls.some(([, args]) => args[0] === 'create-keychain');
    assert.equal(result.calls.filter(([, args]) => args[0] === 'delete-keychain').length, created ? 1 : 0);
  });
});

test('1.6.1 macOS packaging writes descriptive archives and identical legacy aliases', async t => {
  const { artifactNames, validateReceipt } = await import('../scripts/release-lib.mjs');
  for (const arch of ['arm64', 'x64']) await t.test(arch, async () => {
    const result = await runMacPackager(arch, { version: '1.6.1' });
    assert.equal(result.status, 0, result.stderr);
    validateReceipt(result.receipt, '1.6.1');
    const [canonical, alias] = artifactNames('1.6.1', 'macos', arch, 'zip');
    assert.deepEqual(result.receipt.artifacts.map(item => item.name), [canonical, alias]);
    assert.ok(result.calls.at(-1)[1].at(-1).endsWith(canonical));
    assert.deepEqual(result.packages[0].bytes, result.packages[1].bytes);
    assert.equal(result.packages[0].artifact.sha256, result.packages[1].artifact.sha256);
    assert.equal(result.packages[0].artifact.sha512, result.packages[1].artifact.sha512);
  });
});

test('macOS packaging defaults to the native Rust target and rejects mismatched targets before building', async t => {
  const defaultTarget = await runMacPackager('arm64');
  assert.equal(defaultTarget.status, 0, defaultTarget.stderr);
  assert.deepEqual(defaultTarget.calls[0][1].slice(-2), ['--target', 'aarch64-apple-darwin']);
  for (const rustTarget of ['x86_64-apple-darwin', 'aarch64-unknown-linux-gnu', '../../unowned']) await t.test(rustTarget, async () => {
    const result = await runMacPackager('arm64', { rustTarget });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid native macOS Rust target/);
    assert.deepEqual(result.calls, []);
    assert.equal(result.receipt, null);
    assert.equal(result.bytes, null);
    assert.equal(result.previousBundle, 'healthy previous bundle');
  });
  const failedCargo = await runMacPackager('arm64', { cargoFailed: true });
  assert.notEqual(failedCargo.status, 0);
  assert.equal(failedCargo.previousBundle, 'healthy previous bundle');
});

test('missing or tampered Tauri bundle metadata, identity, architecture and signing block ZIP receipts', async t => {
  const cases = [
    ['missing metadata', { missingMetadata: true }, /ENOENT/],
    ['runtime', { metadata: { runtime: 'electron' } }, /metadata does not match/],
    ['metadata version', { metadata: { version: '1.4.2' } }, /metadata does not match/],
    ['metadata updater', { metadata: { updaterConfig: true } }, /metadata does not match/],
    ['project identity', { config: { identifier: 'com.myeyes.tauri.prototype' } }, /project identity/],
    ['bundle identity', { plist: { CFBundleIdentifier: 'com.myeyes.tauri.prototype' } }, /bundle identity/],
    ['bundle version', { plist: { CFBundleVersion: '1' } }, /bundle identity/],
    ['executable name', { plist: { CFBundleExecutable: '../wrong' } }, /bundle identity/],
    ['non-executable file', { executableMode: 0o644 }, /is not executable/],
    ['wrong architecture', { binaryArch: 'x86_64' }, /architecture does not match/],
    ['invalid signature', { signatureFailed: true }, /verification failed/],
    ['Developer ID signature', { signature: 'Authority=Developer ID Application: Fixture\nTeamIdentifier=A123456789\n' }, /ad hoc signature/],
    ['Cargo failure', { cargoFailed: true }, /build failed: cargo/],
  ];
  for (const [name, scenario, expected] of cases) await t.test(name, async () => {
    const result = await runMacPackager('arm64', scenario);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.equal(result.receipt, null);
    assert.equal(result.bytes, null);
    assert.ok(result.calls.every(([command]) => command !== '/usr/bin/ditto'));
  });
});

test('CI and release use locked Rust builds on all six native targets with OS dependencies', async () => {
  const { load } = require('js-yaml');
  const jobs = load(await readFile(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8')).jobs;
  assert.ok(jobs.validate.steps.every(step => !/cargo|rustup/.test(step.run || '')));
  const targets = ['aarch64-apple-darwin', 'x86_64-apple-darwin', 'aarch64-pc-windows-msvc', 'x86_64-pc-windows-msvc', 'aarch64-unknown-linux-gnu', 'x86_64-unknown-linux-gnu'];
  const native = jobs['tauri-native'];
  assert.deepEqual(native.strategy.matrix.include.map(target => target['rust-target']), targets);
  assert.ok(native.steps.some(step => /rustup toolchain install 1\.92\.0/.test(step.run || '')));
  assert.ok(native.steps.some(step => /cmake==3\.31\.10/.test(step.run || '')));
  assert.ok(native.steps.some(step => step.if === "runner.os == 'Linux'" && /libwebkit2gtk-4.1-dev/.test(step.run)));
  for (const command of ['cargo fmt --manifest-path src-tauri/Cargo.toml --check', 'cargo check --manifest-path src-tauri/Cargo.toml --locked --target ${{ matrix.rust-target }}', 'cargo test --manifest-path src-tauri/Cargo.toml --locked --target ${{ matrix.rust-target }}']) assert.ok(native.steps.some(step => step.run === command));
  const release = load(await readFile(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8'));
  for (const step of release.jobs.package.steps.filter(step => /cargo|rustup|cmake==/.test(step.run || ''))) assert.ok(["steps.runtime.outputs.tauri == 'true'", "steps.runtime.outputs.tauri == 'true' && hashFiles('tests/tauri-cross-platform-smoke.cjs') != ''", "matrix.platform != 'windows' && steps.runtime.outputs.tauri == 'true'"].includes(step.if));
  assert.deepEqual(release.jobs.package.strategy.matrix.include.map(target => target['rust-target']), targets);
  assert.ok(release.jobs.package.steps.some(step => step.if?.includes("matrix.platform == 'linux'") && /libfuse2/.test(step.run || '')));
  assert.ok(release.jobs.package.steps.some(step => step.if?.includes("matrix.platform == 'windows'") && /Get-Command 7z/.test(step.run || '')));
  const packageStep = release.jobs.package.steps.find(step => step.name === 'Build native packages');
  const { APPLE_TEAM_ID, RUST_TARGET, ...credentials } = packageStep.env;
  assert.equal(RUST_TARGET, '${{ matrix.rust-target }}');
  assert.equal(APPLE_TEAM_ID, "${{ steps.runtime.outputs.signing == 'true' && vars.APPLE_TEAM_ID || '' }}");
  assert.deepEqual(Object.keys(credentials).sort(), Object.keys(signingEnvironment).filter(name => name !== 'APPLE_TEAM_ID').sort());
  for (const [name, value] of Object.entries(credentials)) assert.equal(value, `\${{ steps.runtime.outputs.signing == 'true' && secrets.${name} || '' }}`);
  // A retried older tag has a packager that would show them to build scripts.
  const select = release.jobs.package.steps.find(step => step.id === 'runtime').run.match(/<<'NODE'\n([^]*)\nNODE/)[1];
  const directory = await mkdtemp(path.join(os.tmpdir(), 'blincho-runtime-'));
  try {
    await mkdir(path.join(directory, 'scripts')); await mkdir(path.join(directory, 'src-tauri'));
    await writeFile(path.join(directory, 'src-tauri/Cargo.toml'), '');
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ version: '1.10.8' }));
    const outputs = async platform => {
      const output = path.join(directory, 'output'); await writeFile(output, '');
      const result = spawnSync(process.execPath, ['-e', select.replaceAll('${{ matrix.platform }}', platform)], { cwd: directory, encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output } });
      assert.equal(result.status, 0, result.stderr);
      return readFile(output, 'utf8');
    };
    assert.equal(await outputs('macos'), 'tauri=true\nsigning=false\n');
    await writeFile(path.join(directory, 'scripts/macos-signing.mjs'), await readFile(path.join(__dirname, '../scripts/macos-signing.mjs')));
    assert.equal(await outputs('macos'), 'tauri=true\nsigning=true\n');
    assert.equal(await outputs('windows'), 'tauri=true\nsigning=false\n');
  } finally { await rm(directory, { recursive: true, force: true }); }
  // Only the packaging step receives them, and pull requests never do.
  const { steps, ...packageJob } = release.jobs.package;
  assert.doesNotMatch(JSON.stringify([release.env, packageJob, steps.filter(step => step !== packageStep)]), /APPLE_/);
  assert.doesNotMatch(JSON.stringify(jobs), /APPLE_|secrets\./);
});
