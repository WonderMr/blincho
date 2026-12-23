// Runs the built App Store edition inside the real sandbox. Unit tests cannot
// see what the sandbox denies. The test copies use a separate identity, so an
// installed Blincho and its data stay untouched.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const manifest = require('../src/data/cameraModelManifest.json');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const readJSON = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function sandboxedCopy(directory, name) {
  const bundle = path.join(directory, name, 'Blincho.app');
  const entitlements = path.join(directory, `${name}.plist`);
  fs.cpSync(path.join(root, 'release/tauri-macos-app-store/Blincho.app'), bundle, { recursive: true, verbatimSymlinks: true });
  execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', 'com.myeyes.sandboxprobe.app', path.join(bundle, 'Contents/Info.plist')]);
  // The only addition to the shipped entitlements lets the test read reports.
  fs.copyFileSync(path.join(root, 'src-tauri/entitlements/app-store.plist'), entitlements);
  execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Add :com.apple.security.temporary-exception.files.absolute-path.read-write array',
    '-c', `Add :com.apple.security.temporary-exception.files.absolute-path.read-write:0 string ${directory}/`, entitlements]);
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--entitlements', entitlements, bundle], { stdio: 'pipe' });
  return path.join(bundle, 'Contents/MacOS/blincho');
}

async function until(read, description, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = read(); if (value) return value; await sleep(100); }
  throw Error('Timed out waiting for ' + description);
}

async function main() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'blincho-app-store-smoke-')));
  const executable = sandboxedCopy(directory, 'first'), other = sandboxedCopy(directory, 'second');
  const profile = path.join(directory, 'profile-test'); fs.mkdirSync(profile);
  const diagnostics = () => readJSON(path.join(profile, 'runtime-diagnostics.json'));
  const send = command => fs.writeFileSync(path.join(profile, 'control.json'), JSON.stringify(command));
  const children = [];
  const start = (file, env) => { const child = spawn(file, [], { env: { ...process.env, ...env }, stdio: 'inherit' }); children.push(child); return child; };
  try {
    const app = start(executable, { BLINCHO_PROTOTYPE_TEST_DIR: profile, BLINCHO_SMOKE_PRESENCE: '1' });
    await until(() => diagnostics()?.renderer?.ready, 'the interface');
    send({ id: 1, operation: 'eval', script: `(async () => {
      const edition = { name: window.desktopAPI.edition, lock: typeof window.desktopAPI.lockComputer, model: {} };
      try {
        for (const file of ${JSON.stringify(manifest.files.map(file => file.name))}) {
          edition.model[file] = (await (await fetch(new URL('camera-model/' + file, document.baseURI))).arrayBuffer()).byteLength;
        }
        edition.remote = await fetch(${JSON.stringify(manifest.baseUrl + 'model.json')}).then(() => 'allowed', () => 'blocked');
      } catch (error) { edition.error = String(error); }
      await window.__TAURI__.core.invoke('renderer_report', { report: { ready: true, edition } });
    })()` });
    const { edition } = await until(() => diagnostics()?.renderer?.edition && diagnostics().renderer, 'the edition report');
    assert.deepEqual(edition, { name: 'app-store', lock: 'undefined', remote: 'blocked',
      model: Object.fromEntries(manifest.files.map(file => [file.name, file.bytes])) });
    // Call detection must work here, or breaks would interrupt calls and the
    // camera could not refine presence.
    const { timer, updates } = await until(() => diagnostics()?.timer?.liveMeetingStatus?.supported && diagnostics(), 'supported call detection');
    assert.equal(timer.liveMeetingStatus.captureSupported, true);
    assert.equal(updates.supportReason, 'app-store');

    // A second copy, such as the website edition, shows the first one and quits.
    const second = start(other, {});
    await until(() => second.exitCode !== null || second.signalCode, 'the second copy to quit', 15_000);
    assert.equal(second.exitCode, 0);
    assert.equal(app.exitCode, null, 'the first copy keeps running');
    send({ id: 2, operation: 'quit' });
    await until(() => app.exitCode !== null, 'quit', 10_000);
    assert.equal(app.exitCode, 0);
  } finally { for (const child of children) if (child.exitCode === null) child.kill('SIGKILL'); }

  for (const name of ['tauri-cross-platform-smoke', 'tauri-local-mcp-smoke', 'tauri-statistics-smoke']) {
    const temporary = path.join(directory, name); fs.mkdirSync(temporary);
    const result = spawnSync(process.execPath, [path.join(__dirname, `${name}.cjs`)], { stdio: 'inherit', timeout: 120_000,
      env: { ...process.env, BLINCHO_PROTOTYPE_EXECUTABLE: executable, RUNNER_TEMP: temporary, TMPDIR: temporary } });
    assert.equal(result.status, 0, name);
  }
  fs.rmSync(directory, { recursive: true, force: true });
  console.log('PASS: the App Store edition works inside the sandbox');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
