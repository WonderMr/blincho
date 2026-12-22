const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, readFile, writeFile, rm, realpath } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { load } = require('js-yaml');

const repo = path.resolve(__dirname, '..');
const TEAM = 'ABCDE12345';
const api = {
  APPLE_API_KEY_P8: '-----BEGIN PRIVATE KEY-----\nc3ludGhldGlj\n-----END PRIVATE KEY-----',
  APPLE_API_KEY_ID: 'KEY1234567',
  APPLE_API_ISSUER_ID: '01234567-89ab-cdef-0123-456789abcdef',
};
const credentials = {
  ...api, APPLE_TEAM_ID: TEAM, APPLE_APP_STORE_P12_BASE64: 'c3ludGhldGlj', APPLE_APP_STORE_P12_PASSWORD: 'synthetic password', APPLE_APP_STORE_PROFILE_BASE64: 'cHJvZmlsZQ==\n',
};
const profile = {
  Platform: ['OSX'], ExpirationDate: '2030-01-01T00:00:00Z',
  Entitlements: { 'com.apple.application-identifier': `${TEAM}.com.myeyes.app`, 'com.apple.developer.team-identifier': TEAM },
};
const application = 'A1'.repeat(20), installer = 'B2'.repeat(20);

async function inTemporaryDirectory(action) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'blincho-app-store-test-')));
  const previous = process.cwd();
  process.chdir(directory);
  try { return await action(directory); } finally { process.chdir(previous); await rm(directory, { recursive: true, force: true }); }
}

test('the App Store bundle is sandboxed, has its own binary and does not promise a computer lock', () => inTemporaryDirectory(async directory => {
  for (const name of ['scripts/bundle-tauri-macos.cjs', 'src-tauri/entitlements/app-store.plist', 'src-tauri/entitlements/developer-id.plist']) {
    await mkdir(path.dirname(name), { recursive: true });
    await writeFile(name, await readFile(path.join(repo, name)));
  }
  await writeFile('package.json', JSON.stringify({ version: '1.5.0' }));
  await mkdir('assets'); await writeFile('assets/icon.icns', 'icon');
  await mkdir('src-tauri/target/app-store', { recursive: true }); await mkdir('src-tauri/target/release', { recursive: true });
  await writeFile('src-tauri/target/app-store/blincho', 'app store'); await writeFile('src-tauri/target/release/blincho', 'website');
  await writeFile('mock.cjs', `Object.defineProperty(process, 'platform', { value: 'darwin' });
    require('node:child_process').execFileSync = (command, args) => command === '/usr/bin/lipo' ? process.env.TEST_ARCHS
      : require('node:fs').appendFileSync('calls.jsonl', JSON.stringify([command, ...args]) + '\\n');`);
  const bundle = (args, env = {}) => spawnSync(process.execPath, ['--require', './mock.cjs', 'scripts/bundle-tauri-macos.cjs', ...args], { encoding: 'utf8', env: { ...process.env, TEST_ARCHS: 'x86_64 arm64\n', ...env } });

  assert.equal(bundle([]).status, 0);
  const result = bundle(['--app-store'], { BLINCHO_BUILD_NUMBER: '42' });
  assert.equal(result.status, 0, result.stderr);
  const website = await readFile('release/tauri-macos/Blincho.app/Contents/Info.plist', 'utf8');
  const contents = 'release/tauri-macos-app-store/Blincho.app/Contents';
  const store = await readFile(`${contents}/Info.plist`, 'utf8');
  assert.equal(await readFile(`${contents}/MacOS/blincho`, 'utf8'), 'app store');
  assert.equal(await readFile('release/tauri-macos/Blincho.app/Contents/MacOS/blincho', 'utf8'), 'website');
  for (const plist of [website, store]) assert.match(plist, /<key>CFBundleIdentifier<\/key><string>com\.myeyes\.app</);
  assert.match(store, /<key>CFBundleShortVersionString<\/key><string>1\.5\.0</);
  assert.match(store, /<key>CFBundleVersion<\/key><string>42</);
  assert.match(website, /<key>CFBundleVersion<\/key><string>1\.5\.0</);
  assert.match(store, /<key>LSApplicationCategoryType<\/key><string>public\.app-category\.healthcare-fitness</);
  assert.match(website, /lock the computer/);
  assert.doesNotMatch(store, /lock the computer/);
  const calls = (await readFile('calls.jsonl', 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls[2], ['/usr/bin/codesign', '--force', '--entitlements', path.join(directory, 'src-tauri/entitlements/app-store.plist'), '--sign', '-', path.join(directory, 'release/tauri-macos-app-store/Blincho.app')]);
  for (const args of [['--app-store', '--debug'], ['--app-store', '--developer-id'], ['--app-store', '--app-store']]) assert.notEqual(bundle(args).status, 0, args.join(' '));
  assert.match(bundle(['--app-store'], { BLINCHO_BUILD_NUMBER: '1</string>' }).stderr, /Invalid macOS build number/);
  const recorded = async () => JSON.parse(await readFile(`${contents}/Resources/blincho-runtime.json`, 'utf8')).arch;
  assert.equal(await recorded(), 'universal');
  for (const [archs, expected] of [['arm64\n', 'arm64'], ['x86_64\n', 'x64']]) {
    assert.equal(bundle(['--app-store'], { TEST_ARCHS: archs }).status, 0);
    assert.equal(await recorded(), expected);
  }
  assert.match(bundle(['--app-store'], { TEST_ARCHS: 'ppc\n' }).stderr, /Unknown architecture/);
}));

test('App Store configuration keeps the interface offline and otherwise matches the website edition', async () => {
  const csp = async file => JSON.parse(await readFile(path.join(repo, 'src-tauri', file), 'utf8')).app.security.csp;
  const store = await csp('tauri.app-store.json');
  assert.equal(store, (await csp('tauri.conf.json')).replace(' https://raw.githubusercontent.com', ''));
  assert.doesNotMatch(store, /https:/);
});

test('credentials are complete, stay out of build scripts and select the right identities', async () => {
  const { appStoreConfiguration, signingConfiguration, withoutSigningSecrets, selectIdentity } = await import('../scripts/macos-signing.mjs');
  assert.equal(appStoreConfiguration({}), null);
  assert.equal(appStoreConfiguration(credentials).teamId, TEAM);
  for (const name of Object.keys(credentials)) assert.throws(() => appStoreConfiguration({ ...credentials, [name]: '' }), new RegExp(name), name);
  assert.throws(() => appStoreConfiguration({ ...credentials, APPLE_APP_STORE_PROFILE_BASE64: '<html>' }), /invalid format: APPLE_APP_STORE_PROFILE_BASE64/);
  // One edition's certificate never satisfies the other.
  assert.throws(() => signingConfiguration(credentials), /missing: APPLE_CERTIFICATE_P12_BASE64/);
  assert.deepEqual(withoutSigningSecrets({ ...credentials, PATH: '/bin' }), { APPLE_TEAM_ID: TEAM, PATH: '/bin' });
  const output = `  1) ${application} "Apple Distribution: Someone (${TEAM})"\n  2) ${installer} "3rd Party Mac Developer Installer: Someone (${TEAM})"\n  3) ${'C3'.repeat(20)} "Developer ID Application: Someone (${TEAM})"\n  4) ${'D4'.repeat(20)} "Apple Distribution: Other (ZZZZZ99999)"\n`;
  assert.equal(selectIdentity(output, TEAM, 'Apple Distribution', '3rd Party Mac Developer Application'), application);
  assert.equal(selectIdentity(output, TEAM, '3rd Party Mac Developer Installer', 'Mac Installer Distribution'), installer);
  assert.equal(selectIdentity(output, TEAM), 'C3'.repeat(20));
  assert.throws(() => selectIdentity(output, TEAM, 'Mac Installer Distribution'), /found 0/);
});

test('only a current Mac App Store profile for this application is accepted', async () => {
  const { checkProfile, distributionEntitlements } = await import('../scripts/app-store-package.mjs');
  const now = new Date('2026-12-22');
  checkProfile(profile, TEAM, now);
  for (const [change, expected] of [
    [{ Entitlements: { 'com.apple.application-identifier': `${TEAM}.com.other.app` } }, /another application/],
    [{ Entitlements: undefined }, /another application/],
    [{ Platform: ['iOS'] }, /not a Mac App Store/],
    [{ ProvisionedDevices: ['device'] }, /not a Mac App Store/],
    [{ ProvisionsAllDevices: true }, /not a Mac App Store/],
    [{ ExpirationDate: '2026-12-21T00:00:00Z' }, /expired/],
    [{ ExpirationDate: undefined }, /expired/],
  ]) assert.throws(() => checkProfile({ ...profile, ...change }, TEAM, now), expected);
  assert.deepEqual(distributionEntitlements({ 'com.apple.security.app-sandbox': true }, TEAM), {
    'com.apple.security.app-sandbox': true, 'com.apple.application-identifier': `${TEAM}.com.myeyes.app`, 'com.apple.developer.team-identifier': TEAM,
  });
});

test('the build uses the edition feature for both architectures, bundles the camera model and rejects private API', () => inTemporaryDirectory(async () => {
  const { buildApplication } = await import('../scripts/app-store-package.mjs');
  await mkdir('dist'); await writeFile('dist/index.html', 'interface');
  await mkdir('camera-model'); await writeFile('camera-model/model.json', 'model');
  await mkdir('src-tauri/target/app-store', { recursive: true });
  await writeFile('src-tauri/tauri.app-store.json', await readFile(path.join(repo, 'src-tauri/tauri.app-store.json')));
  let binary = 'public API only'; const calls = [];
  const run = (command, args, options) => {
    calls.push([path.basename(command), args, options.env]);
    if (command === '/usr/bin/lipo') require('node:fs').writeFileSync(args.at(-1), binary);
    return { status: 0 };
  };
  await buildApplication({ universal: true, env: { ...credentials, PATH: '/bin' }, run });
  const builds = calls.filter(([command]) => command === 'cargo');
  assert.deepEqual(builds.map(([, args]) => args.at(-1)), ['aarch64-apple-darwin', 'x86_64-apple-darwin']);
  for (const [, args, env] of builds) {
    assert.equal(args[args.indexOf('--features') + 1], 'app-store');
    assert.ok(args.includes('--locked'));
    assert.equal(JSON.parse(env.TAURI_CONFIG).build.frontendDist, '../release/app-store-dist');
    assert.deepEqual(Object.keys(env).filter(name => /^APPLE_/.test(name)), ['APPLE_TEAM_ID']);
  }
  assert.equal(await readFile('release/app-store-dist/camera-model/model.json', 'utf8'), 'model');
  assert.equal(await readFile('release/app-store-dist/index.html', 'utf8'), 'interface');
  assert.deepEqual(calls.at(-1)[1], ['scripts/bundle-tauri-macos.cjs', '--app-store']);
  binary = 'text SACLockScreenImmediate text'; calls.length = 0;
  await assert.rejects(buildApplication({ env: {}, run }), /private API: SACLockScreenImmediate/);
  assert.ok(!calls.some(([, args]) => args.includes('--app-store')), 'nothing is bundled');
}));

test('packaging signs with the profile identity, removes the keychain and stops at the first failure', async t => {
  const { packageApplication, upload } = await import('../scripts/app-store-package.mjs');
  const { appStoreConfiguration } = await import('../scripts/macos-signing.mjs');
  const configuration = appStoreConfiguration(credentials);
  const scenario = ({ fail, decoded = profile, identities } = {}) => inTemporaryDirectory(async () => {
    const calls = [], written = {};
    await mkdir('Blincho.app/Contents', { recursive: true });
    const run = (command, args, options = {}) => {
      const tool = path.basename(command);
      calls.push([tool, ...args]);
      if (tool === 'altool' || (tool === 'xcrun' && args[0] === 'altool')) written.key = require('node:fs').readdirSync(options.env.API_PRIVATE_KEYS_DIR);
      if (tool === 'plutil' && args[1] === 'xml1') written.entitlements = JSON.parse(require('node:fs').readFileSync(args[2], 'utf8'));
      if (fail && [tool, ...args].join(' ').includes(fail)) return { status: 1, stdout: '' };
      if (tool === 'plutil' && args[0] === '-extract') return { status: 0, stdout: `${profile[args[1]] ?? '2026-01-01T00:00:00Z'}\n` };
      if (tool === 'plutil' && args[1] === 'json') return { status: 0, stdout: JSON.stringify(args.at(-1).endsWith('profile.plist') ? decoded : { 'com.apple.security.app-sandbox': true }) };
      if (tool === 'security' && args[0] === 'find-identity') return { status: 0, stdout: identities ?? `  1) ${application} "Apple Distribution: S (${TEAM})"\n  2) ${installer} "3rd Party Mac Developer Installer: S (${TEAM})"\n` };
      if (tool === 'security' && args[0] === 'list-keychains') return { status: 0, stdout: '    "/previous.keychain-db"\n' };
      return { status: 0, stdout: '' };
    };
    try {
      const file = await packageApplication('Blincho.app', '1.5.0', configuration, run);
      written.profile = await readFile('Blincho.app/Contents/embedded.provisionprofile', 'utf8');
      await upload(file, configuration, run);
      return { calls, written, file };
    } catch (error) { return { calls, written, error }; }
  });

  await t.test('accepted', async () => {
    const { calls, written, file, error } = await scenario();
    assert.ifError(error);
    assert.equal(path.basename(file), 'Blincho-1.5.0.pkg');
    assert.equal(written.profile, 'profile');
    assert.equal(written.entitlements['com.apple.application-identifier'], `${TEAM}.com.myeyes.app`);
    assert.equal(written.entitlements['com.apple.security.app-sandbox'], true);
    const names = calls.map(call => call.slice(0, 2).join(' '));
    const order = ['security import', 'xattr -cr', 'codesign --force', 'codesign --verify', 'productbuild --component', 'security delete-keychain', 'pkgutil --check-signature', 'xcrun altool'].map(name => names.indexOf(name));
    assert.ok(order.every((value, index) => value >= 0 && (!index || value > order[index - 1])), names.join('\n'));
    const imported = calls.find(call => call[1] === 'import');
    for (const tool of ['/usr/bin/codesign', '/usr/bin/productbuild']) assert.ok(imported.includes(tool));
    const sign = calls.find(call => call[0] === 'codesign'); assert.equal(sign[sign.indexOf('--sign') + 1], application);
    const build = calls.find(call => call[0] === 'productbuild'); assert.equal(build[build.indexOf('--sign') + 1], installer);
    assert.deepEqual(calls.filter(call => call[1] === 'altool').map(call => call[2]), ['--validate-app', '--upload-app']);
    assert.deepEqual(written.key, ['AuthKey_KEY1234567.p8']);
  });
  for (const [name, options, expected] of [
    ['foreign profile', { decoded: { ...profile, Entitlements: {} } }, /another application/],
    ['missing installer certificate', { identities: `  1) ${application} "Apple Distribution: S (${TEAM})"\n` }, /3rd Party Mac Developer Installer/],
    ['signature failure', { fail: 'codesign --force' }, /codesign/],
    ['package failure', { fail: 'productbuild --component' }, /productbuild/],
    ['rejected validation', { fail: '--validate-app' }, /xcrun/],
  ]) await t.test(name, async () => {
    const { calls, error } = await scenario(options);
    assert.match(error?.message ?? '', expected);
    assert.ok(!calls.some(call => call.includes('--upload-app')), 'nothing is uploaded');
    if (calls.some(call => call[1] === 'create-keychain')) assert.ok(calls.some(call => call[1] === 'delete-keychain'));
  });
});

test('the App Store workflow is manual, needs a tag and shows credentials to one step', async () => {
  const text = await readFile(path.join(repo, '.github/workflows/app-store.yml'), 'utf8');
  const workflow = load(text);
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.on.workflow_dispatch.inputs.upload.default, false);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const { steps, env } = workflow.jobs.package;
  assert.equal(steps[0].if, "github.ref_type != 'tag'");
  assert.equal(env.MACOSX_DEPLOYMENT_TARGET, '14.0');
  const run = steps.map(step => step.run || '');
  const nativeTests = run.findIndex(command => /^cargo test .*--features app-store/.test(command));
  assert.ok(run.includes('npm run build') && run.indexOf('npm run build') < nativeTests, 'the native code embeds the built interface');
  assert.ok(run.indexOf('npm run tauri:test:app-store') < run.findIndex(command => command.includes('--universal')) && run.includes('npm run tauri:test:app-store'), 'the sandbox run gates the upload');
  const native = load(await readFile(path.join(repo, '.github/workflows/ci.yml'), 'utf8')).jobs['tauri-native'].steps;
  assert.equal(native.find(step => step.run === 'npm run tauri:test:app-store').if, "matrix.platform == 'macos' && matrix.architecture == 'arm64'");
  const secret = steps.filter(step => /secrets\./.test(JSON.stringify(step)));
  assert.equal(secret.length, 1);
  assert.deepEqual(Object.keys(secret[0].env).filter(name => name.startsWith('APPLE_')).sort(), Object.keys(credentials).sort());
  assert.match(secret[0].run, /^node scripts\/app-store-package\.mjs --universal \$\{\{ inputs\.upload && '--upload' \|\| '' \}\}$/);
  for (const [, version] of text.matchAll(/uses: \S+@(\S+)/g)) assert.match(version, /^[0-9a-f]{40}$/);
  const release = await readFile(path.join(repo, '.github/workflows/release.yml'), 'utf8');
  for (const action of text.match(/uses: \S+/g)) assert.ok(release.includes(action), action);
});
