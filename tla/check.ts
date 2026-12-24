import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFileSync, mkdtempDisposableSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

import tla from 'tla/package.json' with {type: 'json'};

import * as boundaryData from './observed/boundaryData.ts';
import * as customerData from './observed/customerData.ts';

function models(directory: string) {
  return readdirSync(directory)
    .filter(name => name.endsWith('.tla.ts'))
    .sort();
}

using observations = mkdtempDisposableSync(join(tmpdir(), 'shop-things-tla-'));
const files = models(import.meta.dirname).map(name => join(import.meta.dirname, name));
const observed = join(import.meta.dirname, 'observed');
for (const name of models(observed)) {
  const path = join(observations.path, name);
  copyFileSync(join(observed, name), path);
  files.push(path);
}

if (files.length < 16) {
  throw new Error(`Expected at least 16 TLA models, found ${files.length}`);
}

for (const [name, data] of Object.entries({boundaryData, customerData})) {
  const source = Object.entries(data)
    .map(([key, value]) => `export const ${key} = ${JSON.stringify(value)};`)
    .join('\n');
  writeFileSync(join(observations.path, name + '.ts'), source);
}

const cli = new URL(tla.bin.tla, import.meta.resolve('tla/package.json'));
const checker = spawn(
  process.execPath,
  [fileURLToPath(cli), ...files, '-noTE', '-frame', '-strictThrows'],
  {
    cwd: observations.path,
    env: {...process.env, TZ: 'UTC'},
    stdio: ['inherit', 'pipe', 'inherit'],
    timeout: 180_000,
  }
);

const exportSummary = /^tla-ts checks (\d+) of the (\d+) functions that /;
const output = createInterface({input: checker.stdout, crlfDelay: Infinity});
output.on('line', line => {
  const counts = exportSummary.exec(line);
  if (counts && counts[1] !== counts[2]) {
    console.error(`Skipped TLA exports: ${line}`);
    process.exitCode = 1;
  } else {
    console.log(line);
  }
});

const [status, signal] = await once(checker, 'close');
if (status !== 0) {
  throw new Error(`TLA checker failed (${signal ?? status})`);
}
