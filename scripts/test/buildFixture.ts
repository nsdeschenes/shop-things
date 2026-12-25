import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants, lstatSync, realpathSync} from 'node:fs';
import type {BigIntStats} from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {homedir} from 'node:os';
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

type Entry = {path: string; stamp: string; mode: number} & (
  | {kind: 'missing'}
  | {kind: 'file'; bytes: Buffer}
  | {kind: 'link'; target: string}
);
export type CommandResult = {stdout: string; stderr: string};
export type CommandOptions = {cwd?: string};
export type BuildFixture = {
  path: (path: string) => string;
  pnpm: (args: readonly string[], options?: CommandOptions) => Promise<CommandResult>;
  nodeFile: (
    file: string,
    args?: readonly string[],
    options?: CommandOptions
  ) => Promise<CommandResult>;
};
export type FixtureOptions = {sourceRoot?: string; signal?: AbortSignal};
type FixtureCommand = (
  executable: string,
  args: readonly string[],
  cwd: string
) => Promise<CommandResult>;

const execute = promisify(execFile);
const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const cacheRoot = join(homedir(), '.cache/agent-work/shop-things/build-fixtures');
const javascriptExtension = /\.[cm]?js$/;
const forbiddenComponent = /^(?:\.git|node_modules|dist|release|acceptance-reports)$/;
const foreignAbsolute = /^(?:[a-z]:|\\)/i;
const safeLabel = /[^a-z0-9-]/gi;
const pathSeparator = /[\\/]/;
const npmConfiguration = /^npm_config_/i;
const inheritedEnvironmentExclusions = new Set([
  'NODE_PATH',
  'NODE_OPTIONS',
  'NODE_COMPILE_CACHE',
  'NAPI_RS_NATIVE_LIBRARY_PATH',
  'GIT_DIR',
  'GIT_WORK_TREE',
]);
const whitespace = /\s+/;
const sensitiveName =
  /^(?:\.env(?!\.example$).*|.*\.(?:pem|key|p12|pfx)|id_(?:rsa|ed25519))$/i;

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function contained(root: string, path: string): boolean {
  const name = relative(root, path);
  return (
    name === '' || (!isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`))
  );
}

function assertLocalPath(root: string, name: string, path: string): void {
  if (
    isAbsolute(name) ||
    foreignAbsolute.test(name) ||
    name.split(pathSeparator).includes('..') ||
    !contained(root, path)
  ) {
    throw new Error(`Escaping fixture path: ${name}`);
  }
}

function assertLocalAncestor(root: string, path: string, name: string): void {
  let ancestor = path;
  while (contained(root, ancestor)) {
    try {
      if (!contained(root, realpathSync(ancestor))) {
        throw new Error(`Escaping fixture link: ${name}`);
      }

      return;
    } catch (error) {
      if (!isErrno(error, 'ENOENT')) {
        throw error;
      }

      if (lstatSync(ancestor, {throwIfNoEntry: false})?.isSymbolicLink()) {
        throw new Error(`Escaping fixture link: ${name}`, {cause: error});
      }
    }

    ancestor = dirname(ancestor);
  }
}

function privatePath(root: string, name: string): string {
  const path = resolve(root, name);
  assertLocalPath(root, name, path);
  assertLocalAncestor(root, path, name);
  return path;
}

function hash(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function fileStamp(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mode, stat.mtimeNs, stat.ctimeNs].join(':');
}

function sourceStat(path: string): Promise<BigIntStats | null> {
  return lstat(path, {bigint: true}).catch(error => {
    if (error.code === 'ENOENT') {
      return null;
    }

    throw error;
  });
}

async function sourcePath(root: string, name: string): Promise<string> {
  if (
    name
      .split(pathSeparator)
      .some(part => forbiddenComponent.test(part) || sensitiveName.test(part))
  ) {
    throw new Error(`Excluded source path: ${name}`);
  }

  const path = privatePath(root, name);
  for (let parent = dirname(path); parent !== root; parent = dirname(parent)) {
    if ((await sourceStat(parent))?.isSymbolicLink()) {
      throw new Error(`Source has a symlink ancestor: ${name}`);
    }
  }

  return path;
}

async function capturedLink(root: string, path: string, names: ReadonlySet<string>) {
  const target = await readlink(path);
  const resolved = await realpath(path);
  if (
    !contained(root, resolved) ||
    !(await lstat(resolved)).isFile() ||
    !names.has(relative(root, resolved))
  ) {
    throw new Error(`Uncaptured or escaping source link: ${relative(root, path)}`);
  }

  return target;
}

async function capturedBytes(path: string, stamp: string, name: string): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = await file.stat({bigint: true});
    const bytes = await file.readFile();
    const after = await file.stat({bigint: true});
    if (fileStamp(before) !== stamp || fileStamp(after) !== stamp) {
      throw new Error(`Source changed during capture: ${name}`);
    }

    return bytes;
  } finally {
    await file.close();
  }
}

async function snapshot(root: string, names: readonly string[]): Promise<Entry[]> {
  const entries: Entry[] = [];
  const selected = new Set(names);
  const metadata = await Promise.all(
    names.map(async name => sourceStat(privatePath(root, name)))
  );
  for (const [index, name] of names.entries()) {
    const path = await sourcePath(root, name);
    const stat = metadata[index];
    if (!stat) {
      entries.push({path: name, kind: 'missing', stamp: '', mode: 0});
      continue;
    }

    const stamp = fileStamp(stat);
    const mode = Number(stat.mode & 0o777n);
    if (stat.isSymbolicLink()) {
      const target = await capturedLink(root, path, selected);
      entries.push({path: name, kind: 'link', stamp, mode, target});
      continue;
    }

    if (!stat.isFile()) {
      throw new Error(`Unsupported source file: ${name}`);
    }

    const bytes = await capturedBytes(path, stamp, name);
    entries.push({path: name, kind: 'file', stamp, mode, bytes});
  }

  return entries;
}

function inventory(entries: readonly Entry[]) {
  return entries.map(entry => {
    let content: string | null = null;
    if (entry.kind === 'file') {
      content = hash(entry.bytes);
    } else if (entry.kind === 'link') {
      content = entry.target;
    }

    return {path: entry.path, kind: entry.kind, mode: entry.mode, content};
  });
}

async function fileNames(root: string, directory = root): Promise<string[]> {
  const names: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      names.push(...(await fileNames(root, path)));
    } else {
      names.push(relative(root, path));
    }
  }

  return names.sort();
}

async function selectedSourceFiles(caller: string, command: FixtureCommand) {
  const selected = await command(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      '.',
      ':!:repos',
    ],
    caller
  );
  return [...new Set(selected.stdout.split('\0').filter(Boolean))].sort();
}

async function copyCapturedEntries(
  caller: string,
  root: string,
  entries: readonly Entry[]
) {
  for (const entry of entries) {
    if (entry.kind === 'missing') {
      continue;
    }

    const destination = privatePath(root, entry.path);
    await mkdir(dirname(destination), {recursive: true});
    if (entry.kind === 'file') {
      await writeFile(destination, entry.bytes, {flag: 'wx'});
      await chmod(destination, entry.mode);
    } else {
      const target = await realpath(join(caller, entry.path));
      await symlink(
        relative(dirname(destination), join(root, relative(caller, target))),
        destination
      );
    }
  }
}

async function verifyCopiedFiles(root: string, entries: readonly Entry[]) {
  for (const entry of entries) {
    if (entry.kind !== 'file') {
      continue;
    }

    if (
      !entry.bytes.equals(await readFile(privatePath(root, entry.path))) ||
      Number((await lstat(privatePath(root, entry.path))).mode & 0o777) !== entry.mode
    ) {
      throw new Error(`Copied source differs: ${entry.path}`);
    }
  }
}

async function captureSource(caller: string, root: string, command: FixtureCommand) {
  const names = await selectedSourceFiles(caller, command);
  const head = (await command('git', ['rev-parse', 'HEAD'], caller)).stdout.trim();
  const before = await snapshot(caller, names);
  await copyCapturedEntries(caller, root, before);

  const after = await snapshot(caller, names);
  const currentNames = await selectedSourceFiles(caller, command);
  const files = inventory(before);
  const fingerprint = JSON.stringify(files);
  if (
    JSON.stringify(currentNames) !== JSON.stringify(names) ||
    JSON.stringify(inventory(after)) !== fingerprint ||
    before.some((entry, index) => entry.stamp !== after[index]?.stamp)
  ) {
    throw new Error(
      'Source changed during capture: bytes, modes, links, or file set differ'
    );
  }

  const copiedNames = await fileNames(root);
  if (
    JSON.stringify(copiedNames) !==
    JSON.stringify(
      before.filter(entry => entry.kind !== 'missing').map(entry => entry.path)
    )
  ) {
    throw new Error('Copied source file set differs from captured source');
  }

  if ((await command('git', ['rev-parse', 'HEAD'], caller)).stdout.trim() !== head) {
    throw new Error('Source HEAD changed during capture');
  }

  await verifyCopiedFiles(root, before);
  return {root: caller, head, digest: hash(fingerprint), files};
}

function signalProcess(pid: number, started: number): void {
  try {
    process.kill(pid, performance.now() - started < 2000 ? 'SIGTERM' : 'SIGKILL');
  } catch (error) {
    if (!isErrno(error, 'ESRCH')) {
      throw error;
    }
  }
}

async function stopTree(pid: number | undefined): Promise<void> {
  if (!pid) {
    return;
  }

  if (process.platform === 'win32') {
    await execute('taskkill', ['/pid', String(pid), '/T', '/F']).catch(error => {
      if (error.code !== 128) {
        throw error;
      }
    });
    return;
  }

  const descendants = new Set([pid]);
  async function living() {
    const {stdout} = await execute('ps', ['-A', '-o', 'pid=,ppid=,stat=']);
    const rows = stdout
      .trim()
      .split('\n')
      .map(line => {
        const [child, parent, state] = line.trim().split(whitespace);
        return {pid: Number(child), parent: Number(parent), state};
      });
    const childrenByParent = Map.groupBy(rows, row => row.parent);
    // Set iteration visits newly discovered children as parents in the same pass.
    for (const parent of descendants) {
      for (const child of childrenByParent.get(parent) ?? []) {
        descendants.add(child.pid);
      }
    }

    return rows
      .filter(row => descendants.has(row.pid) && !row.state?.startsWith('Z'))
      .map(row => row.pid);
  }

  const started = performance.now();
  let pids = await living();
  while (pids.length !== 0) {
    for (const target of pids.toReversed()) {
      signalProcess(target, started);
    }

    if (performance.now() - started > 5000) {
      throw new Error(`Fixture descendants did not stop: ${pids.join(', ')}`);
    }

    await new Promise(fulfill => setTimeout(fulfill, 25));
    pids = await living();
  }
}

async function inspectLinks(root: string, directory = root): Promise<void> {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      if (!contained(root, await realpath(path))) {
        throw new Error(`Dependency link escapes fixture: ${path}`);
      }
    } else if (entry.isDirectory()) {
      await inspectLinks(root, path);
    }
  }
}

function fixtureEnvironment(root: string, caller: string): NodeJS.ProcessEnv {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !npmConfiguration.test(key) && !inheritedEnvironmentExclusions.has(key)
    )
  );
  const temporary = join(root, '.tmp');
  const path = (inherited.PATH ?? '')
    .split(delimiter)
    .filter(
      entry =>
        !contained(caller, resolve(entry)) && !contained(sourceRoot, resolve(entry))
    )
    .join(delimiter);
  return {
    ...inherited,
    NODE_OPTIONS: '--experimental-strip-types',
    TMPDIR: temporary,
    TMP: temporary,
    TEMP: temporary,
    PATH: path,
  };
}

async function installFixtureRuntime(
  root: string,
  pnpm: (args: readonly string[]) => Promise<CommandResult>
) {
  const lockfile = await readFile(join(root, 'pnpm-lock.yaml'));
  const started = performance.now();
  await pnpm([
    'install',
    '--frozen-lockfile',
    '--package-import-method=copy',
    '--virtual-store-dir=node_modules/.pnpm',
    '--config.enable-global-virtual-store=false',
    '--config.side-effects-cache-readonly=true',
    '--reporter=ndjson',
  ]);
  if (!lockfile.equals(await readFile(join(root, 'pnpm-lock.yaml')))) {
    throw new Error('Frozen fixture install changed its lockfile');
  }

  await inspectLinks(root);
  const {devEngines} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const probe = await pnpm([
    'exec',
    'node',
    '-p',
    'JSON.stringify({path:process.execPath,version:process.versions.node})',
  ]);
  const selected: {path: string; version: string} = JSON.parse(probe.stdout);
  const runtime = await realpath(selected.path);
  if (!contained(root, runtime) || selected.version !== devEngines.runtime.version) {
    throw new Error(`Fixture runtime differs from locked Node: ${runtime}`);
  }

  return {runtime, installMs: performance.now() - started};
}

export async function withBuildFixture<T>(
  label: string,
  callback: (fixture: BuildFixture) => Promise<T>,
  options: FixtureOptions = {}
): Promise<T> {
  const caller = await realpath(options.sourceRoot ?? sourceRoot);
  await mkdir(join(cacheRoot, 'worktrees'), {recursive: true});
  const root = await realpath(
    await mkdtemp(
      join(cacheRoot, 'worktrees', `${label.replace(safeLabel, '-').slice(0, 60)}-`)
    )
  );
  const diagnostics = join(cacheRoot, 'context', basename(root));
  await mkdir(diagnostics, {recursive: true});
  await writeFile(
    join(diagnostics, 'result.json'),
    JSON.stringify({state: 'running', root})
  );
  const environment = fixtureEnvironment(root, caller);
  const stoppingChildren = new Set<Promise<void>>();
  const active = new Map<Promise<CommandResult>, () => Promise<void>>();
  let admission = true;
  let interrupted: Error | undefined;
  const cancellation = Promise.withResolvers<never>();
  void cancellation.promise.catch(() => {});
  let commandCount = 0;
  let runtime = process.execPath;
  function cancel() {
    interrupted ??= new Error('Build fixture interrupted');
    cancellation.reject(interrupted);
    for (const stop of active.values()) {
      void stop().catch(() => {});
    }
  }

  function terminate() {
    process.exitCode = 143;
    cancel();
  }

  options.signal?.addEventListener('abort', cancel, {once: true});
  process.on('SIGTERM', terminate);
  function checkInterruption(message: string): void {
    if (interrupted || options.signal?.aborted) {
      throw interrupted ?? new Error(message);
    }
  }

  function checkAdmission() {
    const unavailable = 'Build fixture callback has ended or was aborted';
    checkInterruption(unavailable);
    if (!admission) {
      throw new Error(unavailable);
    }
  }

  function command(
    executable: string,
    args: readonly string[],
    cwd: string
  ): Promise<CommandResult> {
    try {
      checkAdmission();
    } catch (error) {
      return Promise.reject(error);
    }

    const number = ++commandCount;
    const child = spawn(executable, args, {
      cwd,
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const commandReceipt = writeFile(
      join(diagnostics, `command-${number}.json`),
      JSON.stringify({state: 'running', executable, args, cwd, pid: child.pid})
    );
    // Observe failures immediately, but propagate them only once the child closes.
    void commandReceipt.catch(() => {});
    const chunks: Buffer[] = [];
    const stdoutChunks: Buffer[] = [];
    let stderr = '';
    let stopping: Promise<void> | undefined;
    function stop() {
      if (!stopping) {
        stopping = stopTree(child.pid);
        stoppingChildren.add(stopping);
      }

      return stopping;
    }

    const completion = new Promise<CommandResult>((fulfill, reject) => {
      let spawnError: Error | undefined;
      child.once('error', error => {
        spawnError = error;
      });
      child.stdout.on('data', (bytes: Buffer) => {
        stdoutChunks.push(bytes);
        chunks.push(bytes);
      });
      child.stderr.on('data', (bytes: Buffer) => {
        stderr = (stderr + bytes.toString()).slice(-65536);
        chunks.push(bytes);
      });
      child.once('close', async (code, signal) => {
        try {
          await commandReceipt;
          await writeFile(
            join(diagnostics, `command-${number}.log`),
            Buffer.concat(chunks)
          );
          await writeFile(
            join(diagnostics, `command-${number}.json`),
            JSON.stringify({
              executable,
              args,
              cwd,
              code,
              signal,
              error: spawnError?.message,
            })
          );
          const stdout = Buffer.concat(stdoutChunks).toString();
          if (spawnError || code !== 0 || interrupted) {
            reject(
              new Error(
                `${executable} ${args.join(' ')} failed (${signal ?? code}) in private fixture ${root}\n${stdout.slice(-65536)}\n${stderr}`,
                {cause: spawnError ?? interrupted}
              )
            );
          } else {
            fulfill({stdout, stderr});
          }
        } catch (error) {
          reject(error);
        }
      });
    });
    active.set(completion, stop);
    void completion.then(
      () => active.delete(completion),
      () => active.delete(completion)
    );
    return completion;
  }

  function pnpm(args: readonly string[], cwd = root) {
    const entry = process.env.npm_execpath;
    return entry && javascriptExtension.test(entry)
      ? command(runtime, [entry, ...args], cwd)
      : command(entry ?? 'pnpm', args, cwd);
  }

  let sourceIdentity: Awaited<ReturnType<typeof captureSource>> | undefined;
  const started = performance.now();
  try {
    sourceIdentity = await captureSource(caller, root, command);
    await writeFile(
      join(diagnostics, 'source.json'),
      JSON.stringify(sourceIdentity, null, 2)
    );
    const capturedMs = performance.now() - started;
    await mkdir(join(root, '.tmp'));
    environment.NODE_COMPILE_CACHE = join(root, '.tmp/node-compile-cache');
    const installed = await installFixtureRuntime(root, pnpm);
    runtime = installed.runtime;
    environment.PATH = [
      dirname(runtime),
      join(root, 'node_modules/.bin'),
      environment.PATH,
    ].join(delimiter);
    await writeFile(
      join(diagnostics, 'setup.json'),
      JSON.stringify({
        root,
        capturedMs,
        installMs: installed.installMs,
        runtime,
        installCount: 1,
      })
    );
    const result = await Promise.race([
      cancellation.promise,
      callback({
        path(name) {
          checkAdmission();
          return privatePath(root, name);
        },
        pnpm(args, settings) {
          return pnpm(args, privatePath(root, settings?.cwd ?? '.'));
        },
        nodeFile(file, args = [], settings) {
          return command(
            runtime,
            [privatePath(root, file), ...args],
            privatePath(root, settings?.cwd ?? '.')
          );
        },
      }),
    ]);
    admission = false;
    if (active.size !== 0) {
      throw new Error('Build fixture callback returned with unfinished commands');
    }

    checkInterruption('Build fixture aborted');

    await rm(root, {recursive: true, force: true});
    await writeFile(
      join(diagnostics, 'result.json'),
      JSON.stringify({state: 'passed', root, sourceIdentity, commandCount})
    );
    return result;
  } catch (error) {
    admission = false;
    const completions = [...active.keys()];
    for (const stop of active.values()) {
      void stop().catch(() => {});
    }

    const teardown = await Promise.allSettled(stoppingChildren);
    await Promise.allSettled(completions);
    await writeFile(
      join(diagnostics, 'result.json'),
      JSON.stringify({
        state: interrupted ? 'interrupted' : 'failed',
        root,
        sourceIdentity,
        commandCount,
        error: String(error),
        teardownErrors: teardown
          .filter(result => result.status === 'rejected')
          .map(result => String(result.reason)),
      })
    );
    throw new Error(
      `Build fixture retained at ${root}; diagnostics at ${diagnostics}: ${String(error)}`,
      {
        cause: error,
      }
    );
  } finally {
    admission = false;
    options.signal?.removeEventListener('abort', cancel);
    process.removeListener('SIGTERM', terminate);
  }
}
