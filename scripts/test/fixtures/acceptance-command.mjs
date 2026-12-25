// Executable boundary fixture; the real acceptance runner validates these artifacts.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';

const directory = process.env.ACCEPTANCE_REPORT_DIR;
const debArchitecture = process.arch === 'x64' ? 'amd64' : process.arch;
const args = process.argv.slice(2);
const name = basename(process.argv[1]);
async function json(path, value) {
  await mkdir(join(path, '..'), {recursive: true});
  await writeFile(path, JSON.stringify(value));
}

console.log('fixture command:', name, ...args);
if (args[0] === process.env.FIXTURE_FAIL_COMMAND) {
  console.error('fixture child diagnostic');
  process.exit(23);
}

if (args[0] === '--version') {
  console.log('12.4.2');
}

if (args[0] === 'test') {
  for (const suite of ['contract', 'db', 'electron', 'interface']) {
    await json(join(directory, suite + '-tests.json'), {
      success: true,
      numTotalTests: 1,
      numPassedTests: 1,
      numPendingTests: 0,
      numFailedTests: 0,
    });
  }
}

if (args[0] === 'test:renderer:built') {
  await json('acceptance-reports/renderer/results.json', {
    stats: {expected: 1, unexpected: 0, skipped: 0, flaky: 0},
  });
}

const reportName =
  name === 'packagedRenderer.mjs'
    ? 'packaged-renderer.json'
    : name === 'watcher.mjs'
      ? 'watcher.json'
      : args.includes('test:smoke')
        ? 'package-smoke.json'
        : null;
if (reportName) {
  await json(join(directory, reportName), {
    status: 'passed',
    commit: execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim(),
    artifacts: [
      {
        path: 'tested_1.2.0_' + debArchitecture + '.deb',
        sha256: createHash('sha256').update('tested installer').digest('hex'),
      },
    ],
  });
}

if (args.includes('electron-builder')) {
  await mkdir('release', {recursive: true});
  await writeFile('release/tested_1.2.0_' + debArchitecture + '.deb', 'tested installer');
}
