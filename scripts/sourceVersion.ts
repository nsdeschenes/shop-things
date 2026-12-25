import {createHash} from 'node:crypto';
import {readFile, readdir, realpath} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join, relative} from 'node:path';

import {root} from './workspace.ts';

const configurationFile =
  /^(?:tsconfig.*\.json|(?:vite|vitest(?:\.smoke)?|drizzle|tsdown)\.config\.ts)$/;
const packageRoots = ['contract', 'db', 'electron', 'interface'].map(name =>
  join(root, 'packages', name)
);

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function paths(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {withFileTypes: true}).catch(error => {
    if (isMissingFile(error)) {
      return [];
    }

    throw error;
  });

  const output = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      output.push(...(await paths(path)));
    } else if (entry.isFile()) {
      output.push(path);
    }
  }

  return output;
}

async function resolveDependencyManifest(dependency: string, directories: string[]) {
  for (const directory of directories) {
    const candidate = join(directory, dependency, 'package.json');
    try {
      await readFile(candidate);
      return await realpath(candidate);
    } catch (error) {
      if (!isMissingFile(error)) {
        throw error;
      }
    }
  }

  throw new Error(`Cannot resolve dependency manifest: ${dependency}`);
}

async function dependencyManifests(packageRoot: string) {
  const manifestPath = join(packageRoot, 'package.json');
  const manifest: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  } = JSON.parse(await readFile(manifestPath, 'utf8'));
  const requirePackage = createRequire(manifestPath);
  const dependencies = Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  }).filter(dependency => !dependency.startsWith('@shop-things/'));
  const files = [];
  for (const dependency of dependencies) {
    files.push(
      await resolveDependencyManifest(
        dependency,
        requirePackage.resolve.paths(dependency) ?? []
      )
    );
  }

  return files;
}

export async function sourceVersion() {
  const files = [
    join(root, 'package.json'),
    join(root, 'pnpm-lock.yaml'),
    join(root, 'pnpm-workspace.yaml'),
    join(root, 'tsconfig.json'),
    join(root, 'packages/interface/index.html'),
    ...(await paths(join(root, 'packages/interface/public'))),
    ...(await paths(join(root, 'scripts'))),
  ];
  for (const packageRoot of packageRoots) {
    files.push(
      ...(await paths(join(packageRoot, 'src'))),
      ...(await paths(join(packageRoot, 'test'))),
      ...(await paths(join(packageRoot, 'scripts'))),
      ...(await paths(join(packageRoot, 'migrations'))),
      join(packageRoot, 'package.json'),
      ...(await readdir(packageRoot))
        .filter(entry => configurationFile.test(entry))
        .map(entry => join(packageRoot, entry))
    );
  }

  for (const packageRoot of [root, ...packageRoots]) {
    files.push(...(await dependencyManifests(packageRoot)));
  }

  const hash = createHash('sha256');
  for (const path of files.sort((left, right) => left.localeCompare(right))) {
    hash.update(relative(root, path));
    hash.update(await readFile(path));
  }

  return hash.digest('hex');
}
