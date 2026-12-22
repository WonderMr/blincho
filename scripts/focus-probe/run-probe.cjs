// Temporary experiment: repeat the tray preview smoke unchanged, while an outside
// observer records the real foreground window. Prints one verdict per run.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runs = Number(process.argv[2]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const work = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'focus-probe-'));
const log = path.join(work, 'observer.tsv');
const stop = path.join(work, 'stop');
const observer = spawn('pwsh', ['-NoProfile', '-File', path.join(__dirname, 'observe-focus.ps1'), '-Output', log, '-StopFile', stop],
  { stdio: ['ignore', 'inherit', 'inherit'] });
async function once(index) {
  const child = spawn(process.execPath, [path.join(__dirname, '../../tests/tauri-tray-preview-smoke.cjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; let profile = null; let shownAt = null; let pid = null;
  const reports = []; const startedAt = new Date().toISOString();
  const consume = chunk => {
    output += chunk;
    profile ??= output.match(/smoke profile: (\S+)/)?.[1] ?? null;
    if (!shownAt && output.includes('PASS: native hover/move')) shownAt = new Date().toISOString();
  };
  child.stdout.on('data', consume); child.stderr.on('data', consume);
  const closed = new Promise(resolve => child.once('close', resolve));
  let done = false; closed.then(() => { done = true; });
  let previous = '';
  while (!done) {
    if (profile) try {
      const value = JSON.parse(fs.readFileSync(path.join(profile, 'runtime-diagnostics.json'), 'utf8'));
      pid = value.pid;
      const state = `visible=${value.visible} focused=${value.focused} strict=${value.strict}`;
      if (state !== previous) { previous = state; reports.push(new Date().toISOString() + '\tapp\t' + state); }
    } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'EPERM' && error.code !== 'EBUSY' && !(error instanceof SyntaxError)) throw error; }
    await sleep(100); // the same rate as the smoke test, so reading does not disturb it more
  }
  const code = await closed;
  const seen = fs.readFileSync(log, 'utf8').split('\n').filter(line => shownAt && line.slice(0, 23) >= shownAt.slice(0, 23)
    && line.includes('\tfocus\t'));
  const front = seen.some(line => line.includes(`front=`) && line.split('\t')[2].includes(`pid=${pid} `));
  const pulse = reports.some(line => line.includes('focused=true'));
  console.log(`RUN ${index} exit=${code} pid=${pid} blinchoInFront=${front} appReportedFocused=${pulse}`);
  // Print the whole run, not only the part after "show": the window that was already in front matters most.
  const all = fs.readFileSync(log, 'utf8').split('\n').filter(line => line.includes('\tfocus\t'));
  const before = all.filter(line => line.slice(0, 23) < startedAt.slice(0, 23)).slice(-1);
  const during = all.filter(line => line.slice(0, 23) >= startedAt.slice(0, 23));
  const shown = shownAt ? [shownAt + '\ttest\tshow requested'] : [];
  const timeline = [...before, ...during, ...reports, ...shown].sort().slice(0, 60);
  for (const line of timeline) console.log('   ' + line);
  if (code) console.log(output.split('\n').filter(line => /^(Error|AssertionError)|^\s+at /.test(line)).map(line => '   ' + line.slice(0, 300)).join('\n'));
  return { code, front, pulse };
}
(async () => {
  for (let count = 0; count < 200 && !fs.existsSync(log); count += 1) await sleep(100);
  console.log(fs.readFileSync(log, 'utf8').split('\n')[0]);
  const results = [];
  for (let index = 1; index <= runs; index += 1) results.push(await once(index));
  fs.writeFileSync(stop, '');
  const count = predicate => results.filter(predicate).length;
  console.log(`SUMMARY runs=${runs} failed=${count(r => r.code)} failedWithBlinchoInFront=${count(r => r.code && r.front)} passed=${count(r => !r.code)}`);
  // A failed baseline is a result of this experiment. Only the fixed version must pass.
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `failed=${count(r => r.code) > 0}\n`);
  if (process.argv[3] === 'must-pass' && count(r => r.code)) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; fs.writeFileSync(stop, ''); });
