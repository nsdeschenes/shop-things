import childProcess from 'node:child_process';
import {createRequire, syncBuiltinESMExports} from 'node:module';
const requireElectron = createRequire(
  process.env.WATCHER_ROOT + '/packages/electron/package.json'
);
const executable = requireElectron('electron');
const spawn = childProcess.spawn;
function spawnTracked(command, args, options) {
  const child = spawn(command, args, options);
  if (options?.detached && child.pid) {
    // Only the launcher's private channel may identify groups for cleanup.
    process.send({type: 'group-start', pid: child.pid});
    child.once('exit', () => process.send({type: 'group-exit', pid: child.pid}));
  }

  return child;
}

childProcess.spawn = (command, args, options) => {
  if (command !== executable) {
    // prepare() starts every build by building the contract package.
    if (args?.slice(-3).join(' ') === '--filter @shop-things/contract build') {
      console.log('WATCHER_BUILD');
    }

    return spawnTracked(command, args, options);
  }

  const electronArgs = [
    process.env.WATCHER_ENTRY,
    '--user-data-dir=' + process.env.WATCHER_DATA,
    '--remote-debugging-port=' + process.env.WATCHER_DEBUG_PORT,
    ...(process.env.SHOP_THINGS_ACCEPTANCE_NO_SANDBOX === 'true' ? ['--no-sandbox'] : []),
  ];
  const child = spawnTracked(command, electronArgs, options);
  console.log(
    'WATCHER_SPAWN ' +
      JSON.stringify({pid: child.pid, connected: child.connected, args: electronArgs})
  );
  child.once('exit', (code, signal) =>
    console.log('WATCHER_EXIT ' + JSON.stringify({pid: child.pid, code, signal}))
  );
  return child;
};

syncBuiltinESMExports();
const {develop} = await import(process.env.WATCHER_ROOT + '/scripts/development.ts');
await develop();
