import {runIfMain, runTypeScript} from './workspace.ts';

const projects = {
  contract: ['tsconfig.typecheck.json'],
  db: ['tsconfig.typecheck.json'],
  electron: ['tsconfig.typecheck.json'],
  interface: [
    'tsconfig.typecheck.json',
    'tsconfig.node.json',
    'tsconfig.typecheck.contract.json',
  ],
  scripts: ['tsconfig.json'],
};
type Package = keyof typeof projects;

function isPackage(name: string): name is Package {
  return Object.hasOwn(projects, name);
}

async function typecheck(packages: Package[]) {
  const pending = packages.flatMap(name =>
    projects[name].map(project => ({name, project}))
  );
  const failures: Error[] = [];

  async function worker() {
    for (let task = pending.shift(); task; task = pending.shift()) {
      const {name, project} = task;
      const directory = name === 'scripts' ? './' : `../packages/${name}/`;
      const config = new URL(directory + project, import.meta.url);
      try {
        await runTypeScript(config.href, [
          '--noEmit',
          '--incremental',
          '--tsBuildInfoFile',
          `node_modules/.cache/typecheck/${project}.tsbuildinfo`,
          '-p',
          project,
        ]);
      } catch (cause) {
        failures.push(new Error(`Type checking ${name}/${project} failed`, {cause}));
      }
    }
  }

  // Each TypeScript compiler already uses multiple cores.
  await Promise.all([worker(), worker()]);
  if (failures.length) {
    throw new AggregateError(failures, 'Type checking failed');
  }
}

await runIfMain(import.meta.url, () => {
  const name = process.argv[2];
  if (name === undefined) {
    return typecheck(Object.keys(projects).filter(isPackage));
  }

  if (isPackage(name)) {
    return typecheck([name]);
  }

  throw new Error(`Unknown type-check package: ${name}`);
});
