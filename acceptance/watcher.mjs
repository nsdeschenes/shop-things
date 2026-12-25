import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, writeFile, realpath} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {release, tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {observeOutput, sourceProbe, WatcherGroups} from './watcherSupport.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const reportDirectory =
  process.env.ACCEPTANCE_REPORT_DIR ?? join(root, 'acceptance-reports');
await mkdir(reportDirectory, {recursive: true});
const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
if (dirty) {
  throw new Error('Require clean committed sources before watcher acceptance');
}

const req = createRequire(join(root, 'package.json'));
const {chromium, expect} = req('@playwright/test');
const electron = createRequire(join(root, 'packages/electron/package.json'))('electron');
const directory = await realpath(await mkdtemp(join(tmpdir(), 'shop-things-watcher-')));
const report = {
  schemaVersion: 1,
  status: 'running',
  commit,
  root,
  directory,
  startedAt: new Date().toISOString(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    os: release(),
    node: process.version,
    sandboxDisabled: process.env.SHOP_THINGS_ACCEPTANCE_NO_SANDBOX === 'true',
    electron: createRequire(root + '/packages/electron/package.json')(
      'electron/package.json'
    ).version,
  },
  events: [],
  passed: false,
  cleanup: false,
};
const control = join(directory, 'control.json');
await writeFile(control, JSON.stringify({discard: false}));
const isolation = spawnSync(
  electron,
  [
    join(root, 'acceptance/watcherIsolation.cjs'),
    '--user-data-dir=' + directory,
    ...(process.env.SHOP_THINGS_ACCEPTANCE_NO_SANDBOX === 'true' ? ['--no-sandbox'] : []),
  ],
  {
    env: {...process.env, ELECTRON_RUN_AS_NODE: '', SHOP_THINGS_EXPECTED_DATA: directory},
    encoding: 'utf8',
    timeout: 10000,
  }
);
console.log(isolation.stdout);
if (isolation.status !== 0) {
  throw new Error('Flag isolation probe failed: ' + isolation.stderr);
}

const {createDatabase, createCustomer, openExistingDatabase, listCustomers} =
  await import(root + '/packages/db/dist/index.js');
const path = join(directory, 'customers.sqlite');
const db = await createDatabase(path, {
  migrationsFolder: root + '/packages/db/migrations',
});
await createCustomer(db.db, {
  firstName: 'Watcher',
  lastName: 'Proof',
  address: '',
  city: '',
  province: '',
  postalCode: '',
  phone: '',
  email: '',
  stock: 0,
  balance: '0.00',
  previousBalance: '0.00',
  donate: false,
  hasPickup: false,
  comments: '',
});
await db.close();
await writeFile(join(directory, 'database.json'), JSON.stringify({path}));
const server = createServer();
await new Promise(done => server.listen(0, '127.0.0.1', done));
const port = server.address().port;
await new Promise(done => server.close(done));
const probe = sourceProbe(join(root, 'packages/interface/src'));
const groups = new WatcherGroups();
for (const [signal, exitCode] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  process.once(signal, () => {
    try {
      probe.remove();
    } catch (error) {
      console.error(error);
    } finally {
      groups.terminate(console.error);
      process.exit(exitCode);
    }
  });
}

let launcher,
  browser,
  output = '',
  allOutput = '',
  launcherError,
  closed = false,
  builds = 0;
const pids = [];
const dialogs = [];
function failLauncher(error) {
  launcherError ??= error;
}

function record(message) {
  report.events.push({at: Date.now(), message});
  console.log(message);
}

async function until(predicate, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (true) {
    if (launcherError) {
      throw launcherError;
    }

    if (predicate()) {
      return;
    }

    if (closed) {
      throw new Error('Launcher exited during ' + label);
    }

    if (Date.now() > end) {
      throw new Error('Timeout ' + label + '\n' + output.slice(-2500));
    }

    await delay(100);
  }
}

async function attach() {
  await until(() => output.includes('DevTools listening'), 'debugger');
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, {timeout: 10000});
  report.chromium = browser.version();
  let page;
  await expect
    .poll(
      () => {
        page = browser
          .contexts()
          .flatMap(context => context.pages())
          .find(candidate => candidate.url().startsWith('http://127.0.0.1:5173/'));
        return Boolean(page);
      },
      {timeout: 15000}
    )
    .toBe(true);
  page.on('pageerror', e => record('PAGEERROR ' + e.message));
  await expect(page.getByRole('heading', {name: 'Customers', exact: true})).toBeVisible({
    timeout: 15000,
  });
  return page;
}

function recordProcessEvent(line) {
  if (line === 'WATCHER_BUILD') {
    builds++;
    record(line);
    return;
  }

  const separator = line.indexOf(' ');
  switch (line.slice(0, Math.max(0, separator))) {
    case 'WATCHER_DIALOG': {
      const dialog = JSON.parse(line.slice(separator + 1));
      dialogs.push(dialog);
      report.events.push({at: Date.now(), dialog});
      break;
    }

    case 'WATCHER_SPAWN': {
      const data = JSON.parse(line.slice(separator + 1));
      pids.push(data.pid);
      report.events.push({at: Date.now(), spawn: data});
      break;
    }

    case 'WATCHER_EXIT':
      report.events.push({at: Date.now(), exit: JSON.parse(line.slice(separator + 1))});
  }
}

async function expectStay(trigger, message, label, pid, page) {
  const before = dialogs.length;
  const beforeBuilds = builds;
  output = '';
  trigger();
  await until(() => dialogs.length > before && output.includes(message), label, 20000);
  expect(dialogs.slice(before)).toEqual([
    {pid, message: 'Discard unsaved changes?', discard: false},
  ]);
  expect(pids).toEqual([pid]);
  await expect(page.getByRole('textbox', {name: 'Balance ($)', exact: true})).toHaveValue(
    '-'
  );
  await delay(1200);
  expect(dialogs).toHaveLength(before + 1);
  expect(builds).toBe(beforeBuilds);
  expect(pids).toEqual([pid]);
}

try {
  launcher = spawn(process.execPath, [join(root, 'acceptance/watcherLauncher.mjs')], {
    cwd: root,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      WATCHER_ROOT: root,
      WATCHER_ENTRY: join(root, 'acceptance/watcherEntry.mjs'),
      WATCHER_MAIN: root + '/packages/electron/dist/main.js',
      WATCHER_DATA: directory,
      WATCHER_CONTROL: control,
      WATCHER_DEBUG_PORT: String(port),
    },
  });
  launcher.on('error', failLauncher);
  launcher.stdin.on('error', failLauncher);
  launcher.once('close', () => {
    closed = true;
  });
  launcher.once('exit', () => {
    void groups.exited(launcher.pid).catch(failLauncher);
  });
  launcher.on('message', ({type, pid}) => {
    try {
      if (type === 'group-start') {
        groups.add(pid);
      } else if (type === 'group-exit') {
        void groups.exited(pid).catch(failLauncher);
      }
    } catch (error) {
      failLauncher(error);
    }
  });
  groups.add(launcher.pid);
  observeOutput(
    launcher.stdout,
    launcher.stderr,
    text => {
      output += text;
      allOutput += text;
      process.stdout.write(text);
    },
    recordProcessEvent,
    failLauncher
  );

  let page = await attach();
  const first = pids[0];
  record('FIRST_PID ' + first);
  expect(report.events.find(entry => entry.spawn)?.spawn.connected).toBe(true);
  await page.getByRole('link', {name: 'Watcher Proof'}).click();
  await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
  await page.getByRole('textbox', {name: 'Balance ($)', exact: true}).fill('-');
  expect(builds).toBeGreaterThan(0);
  await expectStay(
    () => probe.write('// watcher supporting probe\n'),
    'Restart was not approved',
    'Stay denial',
    first,
    page
  );
  record('STAY_RETAINS_PID_DRAFT_BUILD');
  await expectStay(
    () => launcher.kill('SIGTERM'),
    'The application remains open. Type r',
    'denied parent shutdown',
    first,
    page
  );
  await expectStay(
    () => probe.write('// watcher resumed polling probe\n'),
    'Restart was not approved',
    'resumed source polling',
    first,
    page
  );
  record('DENIED_PARENT_SHUTDOWN_RESUMES_POLLING');
  await writeFile(control, JSON.stringify({discard: true}));
  await browser.close();
  browser = null;
  output = '';
  launcher.stdin.write('r\n');
  await until(() => pids.length === 2, 'approved replacement');
  page = await attach();
  expect(pids[1]).not.toBe(first);
  expect(report.events.find(entry => entry.exit?.pid === first)?.exit).toEqual({
    pid: first,
    code: 0,
    signal: null,
  });
  record('APPROVED_REPLACEMENT ' + pids[1]);
  await browser.close();
  browser = null;
  output = '';
  probe.write('this is invalid syntax !\n');
  await until(
    () => output.includes('Fix any build errors'),
    'failed prerequisite',
    30000
  );
  expect(pids).toHaveLength(2);
  expect(report.events.find(entry => entry.exit?.pid === pids[1])?.exit).toEqual({
    pid: pids[1],
    code: 0,
    signal: null,
  });
  record('BUILD_FAILURE_NO_REPLACEMENT');
  output = '';
  probe.remove();
  launcher.stdin.write('r\n');
  await until(() => pids.length === 3, 'fixed build replacement');
  page = await attach();
  record('FIXED_SOURCE_FRESH_REPLACEMENT ' + pids[2]);
  await browser.close();
  browser = null;
  launcher.kill('SIGTERM');
  await until(() => closed, 'graceful parent shutdown', 20000);
  expect(report.events.find(entry => entry.exit?.pid === pids[2])?.exit).toEqual({
    pid: pids[2],
    code: 0,
    signal: null,
  });
  expect(launcher.exitCode).toBe(0);
  record('GRACEFUL_PARENT_SHUTDOWN');
  const reopened = await openExistingDatabase(path, {
    migrationsFolder: root + '/packages/db/migrations',
  });
  const rows = await listCustomers(reopened.db, '');
  expect(rows[0].balance).toBe('0.00');
  await reopened.close();
  report.passed = true;
} catch (error) {
  record('FAILURE ' + error.stack);
  report.error = error.stack;
} finally {
  try {
    probe.remove();
    await writeFile(control, JSON.stringify({discard: true}));
  } catch (error) {
    record('CLEANUP_FAILURE ' + error.message);
    report.passed = false;
  }

  if (browser) {
    await browser.close().catch(error => record('CLEANUP_FAILURE ' + error.message));
  }

  if (launcher) {
    try {
      await groups.cleanup(launcher, record);
      report.cleanup = true;
    } catch (error) {
      record('CLEANUP_FAILURE ' + error.message);
    }
  }

  if (launcherError && report.passed) {
    record('FAILURE ' + launcherError.stack);
    report.passed = false;
  }

  report.finishedAt = new Date().toISOString();
  report.status = report.passed && report.cleanup ? 'passed' : 'failed';
  report.sourceRestored = !existsSync(probe.path);
  report.cleanAfter =
    execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: root,
      encoding: 'utf8',
    }).trim() === '';
  if (!report.cleanAfter || !report.sourceRestored) {
    report.status = 'failed';
    report.passed = false;
  }

  await writeFile(join(reportDirectory, 'watcher.json'), JSON.stringify(report, null, 2));
  await writeFile(join(reportDirectory, 'watcher.log'), allOutput);
}

if (report.status !== 'passed') {
  process.exitCode = 1;
}
