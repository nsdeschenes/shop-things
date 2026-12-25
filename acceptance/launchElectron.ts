import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

import {_electron, expect, test} from '@playwright/test';

const executablePath = createRequire(
  new URL('../packages/electron/package.json', import.meta.url)
)('electron');
const entry = fileURLToPath(new URL('./electron-entry.mjs', import.meta.url));

// Scenarios retain their own data and assertions; only built-entry isolation is shared.
export default async function launchElectron(
  directory: string,
  env: Record<string, string> = {}
) {
  const noSandboxRequested = process.env.SHOP_THINGS_ACCEPTANCE_NO_SANDBOX === 'true';
  const application = await _electron.launch({
    executablePath,
    chromiumSandbox: !noSandboxRequested,
    args: [...(noSandboxRequested ? ['--no-sandbox'] : []), entry],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      SHOP_THINGS_ACCEPTANCE_DATA: directory,
      VITE_DEV_SERVER_URL: '',
      ...env,
    },
  });
  try {
    const noSandboxSwitch = await application.evaluate(({app}) =>
      app.commandLine.hasSwitch('no-sandbox')
    );
    test.info().annotations.push({
      type: 'electron-sandbox',
      description: JSON.stringify({noSandboxRequested, noSandboxSwitch}),
    });
    expect(noSandboxSwitch).toBe(noSandboxRequested);
    return application;
  } catch (error) {
    await application.close();
    throw error;
  }
}
