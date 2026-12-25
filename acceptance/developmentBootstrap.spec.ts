import {glob, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {expect, test} from '@playwright/test';
import type {Page} from '@playwright/test';

import launchElectron from './launchElectron.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const requireInterface = createRequire(
  new URL('../packages/interface/package.json', import.meta.url)
);
const {createServer, loadConfigFromFile} = await import(requireInterface.resolve('vite'));

const databaseTabUrl = /#\/settings\/database$/;
const monitoringTabUrl = /#\/settings\/monitoring$/;

test('cold real Vite development boots the live renderer and retains invalid edits on native Stay', () =>
  verifyDevelopmentBoot(false));

test('warm Vite cache from before Settings tabs loads both tabs without React hook errors', () =>
  verifyDevelopmentBoot(true));

test('packaged application omits the developer tools menu command', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-packaged-devtools-'));
  const application = await launchElectron(directory, {
    SHOP_THINGS_ACCEPTANCE_PACKAGED: 'true',
    SHOP_THINGS_ACCEPTANCE_RESOURCES: join(root, 'packages/db'),
  });
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole('heading', {name: 'Set Up Your Database'})).toBeVisible();
    expect(
      await application.evaluate(({Menu}) =>
        Menu.getApplicationMenu()!
          .items.find(item => item.label === 'View')!
          .submenu!.items.some(item => item.role?.toLowerCase() === 'toggledevtools')
      )
    ).toBe(false);
    expect(
      await application.evaluate(({session}) =>
        session.defaultSession.extensions
          .getAllExtensions()
          .some(extension => extension.name === 'React Developer Tools')
      )
    ).toBe(false);
  } finally {
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});

type DevelopmentApplication = Awaited<ReturnType<typeof launchElectron>>;

async function seedWarmCache(directory: string, cacheDir: string) {
  const imports = new Set(['react/jsx-runtime', 'react/jsx-dev-runtime']);
  for await (const path of glob('**/*.{ts,tsx}', {
    cwd: join(root, 'packages/interface/src'),
  })) {
    if (path.includes('.test.')) {
      continue;
    }

    const source = await readFile(join(root, 'packages/interface/src', path), 'utf8');
    for (const match of source.matchAll(/\b(?:from\s+|import\s*)['"]([^'"\s]+)['"]/g)) {
      const name = match[1]!;
      if (
        !name.startsWith('.') &&
        !name.startsWith('@shop-things/') &&
        name !== '@base-ui/react/tabs'
      ) {
        imports.add(name);
      }
    }
  }

  const entry = join(directory, 'before-tabs.ts');
  await symlink(
    join(root, 'packages/interface/node_modules'),
    join(directory, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await writeFile(
    entry,
    [...imports]
      .sort()
      .map(name => `import '${name}';`)
      .join('\n')
  );
  // Vite merges include arrays, so filter the loaded config before creating the seed.
  const {config} = await loadConfigFromFile(
    {command: 'serve', mode: 'development'},
    join(root, 'packages/interface/vite.config.ts')
  );
  const seed = await createServer({
    ...config,
    root: join(root, 'packages/interface'),
    configFile: false,
    cacheDir,
    optimizeDeps: {
      ...config.optimizeDeps,
      include: config.optimizeDeps.include.filter(
        (name: string) => name !== '@base-ui/react/tabs'
      ),
      entries: [entry],
    },
    server: {host: '127.0.0.1', port: 0, strictPort: true},
  });
  try {
    await seed.listen();
    await expect
      .poll(
        async () => {
          const metadata = JSON.parse(
            await readFile(join(cacheDir, 'deps/_metadata.json'), 'utf8').catch(
              () => '{}'
            )
          );
          return {
            react: Boolean(metadata.optimized?.react),
            tabs: Boolean(metadata.optimized?.['@base-ui/react/tabs']),
          };
        },
        {timeout: 60000}
      )
      .toEqual({react: true, tabs: false});
  } finally {
    await seed.close();
  }
}

async function verifyDevTools(
  application: DevelopmentApplication,
  page: Page,
  warm: boolean
) {
  if (process.env.SHOP_THINGS_REACT_DEVTOOLS === 'true') {
    expect(
      await application.evaluate(
        ({session}) =>
          session.defaultSession.extensions
            .getAllExtensions()
            .find(extension => extension.name === 'React Developer Tools')?.name
      )
    ).toBe('React Developer Tools');
    await expect
      .poll(() =>
        page.evaluate(
          () => Reflect.get(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__')?.renderers?.size > 0
        )
      )
      .toBe(true);
  }

  if (!warm) {
    for (const opened of [true, false]) {
      await application.evaluate(({BrowserWindow, Menu}) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        const command = Menu.getApplicationMenu()!
          .items.find(item => item.label === 'View')!
          .submenu!.items.find(item => item.role?.toLowerCase() === 'toggledevtools');
        if (!command) {
          throw new Error('The development View menu is missing Developer Tools');
        }

        command.click({}, window, window.webContents);
      });
      await expect
        .poll(() =>
          application.evaluate(({BrowserWindow}) =>
            BrowserWindow.getAllWindows()[0]!.webContents.isDevToolsOpened()
          )
        )
        .toBe(opened);
      if (opened && process.env.SHOP_THINGS_REACT_DEVTOOLS === 'true') {
        await expect
          .poll(
            () =>
              application.evaluate(async ({BrowserWindow}) => {
                const devtools =
                  BrowserWindow.getAllWindows()[0]!.webContents.devToolsWebContents;
                if (!devtools || devtools.isLoading()) {
                  return [];
                }

                return devtools.executeJavaScript(`(async () => {
                const {ViewManager} = await import('devtools://devtools/bundled/ui/legacy/legacy.js');
                return [...ViewManager.ViewManager.instance().views.values()].map(view => view.title());
              })()`);
              }),
            {timeout: 30000}
          )
          .toEqual(
            expect.arrayContaining([
              expect.stringContaining('Components'),
              expect.stringContaining('Profiler'),
            ])
          );
      }
    }
  }
}

async function closeDevelopmentProbe(
  application: DevelopmentApplication,
  diagnostics: string[]
) {
  await application
    .evaluate(() => Reflect.set(globalThis, 'acceptanceDiscard', true))
    .catch(() => {});
  const closed = await Promise.race([
    application
      .close()
      .then(() => true)
      .catch(() => false),
    delay(3000).then(() => false),
  ]);
  if (!closed) {
    diagnostics.push(
      'Failed probe cleanup: exit only its own Electron child; no protected shutdown proof.'
    );
    await application
      .evaluate(({app}) => app.exit(0))
      .catch(() => application.process().kill('SIGKILL'));
  }

  return closed;
}

async function verifyDevelopmentBoot(warm: boolean) {
  const testInfo = test.info();
  test.setTimeout(120000);
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-vite-'));
  const initialCwd = process.cwd();
  const diagnostics: string[] = [];
  let application: Awaited<ReturnType<typeof launchElectron>> | undefined;
  let server: Awaited<ReturnType<typeof createServer>>;
  let passed = false;
  try {
    // Match pnpm dev's interface working directory without spawning another Vite child.
    process.chdir(join(root, 'packages/interface'));
    const cacheDir = join(directory, 'vite-cache');
    if (warm) {
      await seedWarmCache(directory, cacheDir);
    }

    server = await createServer({
      root: join(root, 'packages/interface'),
      configFile: join(root, 'packages/interface/vite.config.ts'),
      cacheDir,
      server: {host: '127.0.0.1', port: 0, strictPort: true},
    });
    expect(server.config.server.hmr).toBe(false);
    expect(server.config.optimizeDeps.holdUntilCrawlEnd).toBe(false);
    expect(server.config.optimizeDeps.include).toContain('@base-ui/react/tabs');
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') {
      throw new Error('No ephemeral Vite port');
    }

    const url = `http://127.0.0.1:${address.port}/`;
    diagnostics.push(
      `Actual Vite ${url}; ${warm ? 'warm' : 'cold'} cache ${server.config.cacheDir}`
    );
    application = await launchElectron(directory, {
      SHOP_THINGS_ACCEPTANCE_SEED_CUSTOMERS: 'true',
      VITE_DEV_SERVER_URL: url,
    });
    await expect
      .poll(() => application!.windows().some(page => page.url().startsWith(url)), {
        timeout: 15000,
      })
      .toBe(true);
    const page = application.windows().find(page => page.url().startsWith(url))!;
    await page.setViewportSize({width: 1440, height: 1100});
    page.on('console', message =>
      diagnostics.push(`console ${message.type()}: ${message.text()}`)
    );
    page.on('pageerror', error => diagnostics.push(`pageerror ${error.stack}`));
    page.on('requestfailed', request =>
      diagnostics.push(`requestfailed ${request.url()}: ${request.failure()?.errorText}`)
    );
    await expect(page.getByRole('link', {name: 'Alpha One'})).toBeVisible({
      timeout: 15000,
    });
    await verifyDevTools(application, page, warm);

    await expect(page.getByText('Live mode', {exact: false})).toHaveCount(0);
    expect(page.url()).toBe(url + '#/customers');
    await expect(page.locator('main')).toHaveCSS('padding-left', '24px');
    await expect(page.locator('main')).toHaveCSS('max-width', '1240px');
    await page.getByRole('link', {name: 'Database settings', exact: true}).click();
    await expect(
      page.getByRole('heading', {name: 'Settings', exact: true})
    ).toBeVisible();
    await expect(page.locator('main')).toHaveCSS('padding-left', '32px');
    await expect(page.locator('main')).toHaveCSS('max-width', '1120px');
    await expect(page.getByRole('tab', {name: 'Database'})).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page).toHaveURL(url + '#/settings/database');
    await expect(page.getByRole('tab', {name: 'Database'})).toHaveAttribute(
      'href',
      databaseTabUrl
    );
    await expect(page.getByRole('tab', {name: 'Monitoring'})).toHaveAttribute(
      'href',
      monitoringTabUrl
    );
    await page.screenshot({
      path: testInfo.outputPath('settings-database.png'),
      fullPage: true,
    });
    await page.getByRole('tab', {name: 'Database'}).focus();
    await page.getByRole('tab', {name: 'Database'}).press('ArrowRight');
    await expect(page.getByRole('tab', {name: 'Monitoring'})).toBeFocused();
    await page.getByRole('tab', {name: 'Monitoring'}).press('Enter');
    await expect(page.getByRole('tab', {name: 'Monitoring'})).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page).toHaveURL(url + '#/settings/monitoring');
    await page.goBack();
    await expect(page.getByRole('tab', {name: 'Database'})).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await page.goForward();
    await expect(page.getByRole('tab', {name: 'Monitoring'})).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await expect(page.getByRole('region', {name: 'Active database'})).toHaveCount(0);
    await expect(page.getByRole('region', {name: 'Monitoring'})).toHaveCSS(
      'padding-left',
      '24px'
    );
    await page.screenshot({
      path: testInfo.outputPath('development-settings.png'),
      fullPage: true,
    });
    await page.getByRole('link', {name: 'Back to customers'}).click();
    await page.getByRole('link', {name: 'Alpha One'}).click();
    await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
    await expect(page.locator('main')).toHaveCSS('padding-left', '24px');
    await expect(page.locator('main form')).toHaveCSS('padding-left', '22px');
    const balance = page.getByRole('textbox', {name: 'Balance ($)', exact: true});
    await balance.fill('-');
    const before = page.url();
    await application.evaluate(({BrowserWindow}) =>
      BrowserWindow.getAllWindows()[0].close()
    );
    await expect
      .poll(() =>
        application!.evaluate(
          () =>
            Reflect.get(globalThis, 'acceptanceDialogs').filter(
              (options: {message: string}) =>
                options.message === 'Discard unsaved changes?'
            ).length
        )
      )
      .toBe(1);
    await expect(balance).toBeEnabled();
    await expect(balance).toHaveValue('-');
    expect(page.url()).toBe(before);
    expect(
      await application.evaluate(() => Reflect.get(globalThis, 'acceptanceIpc'))
    ).toEqual(
      expect.arrayContaining([
        'shop-things:document',
        'shop-things:draft-register',
        'shop-things:database.status',
        'shop-things:customers.get',
      ])
    );
    expect(diagnostics.join('\n')).not.toContain(
      "Cannot read properties of null (reading 'useRef')"
    );
    expect(diagnostics.join('\n')).not.toContain('Invalid hook call');
    passed = true;
  } finally {
    if (application && !(await closeDevelopmentProbe(application, diagnostics))) {
      passed = false;
    }

    await server?.close();
    process.chdir(initialCwd);
    await testInfo.attach('actual-vite.log', {
      body: diagnostics.join('\n'),
      contentType: 'text/plain',
    });
    await rm(directory, {recursive: true, force: true});
  }

  expect(passed).toBe(true);
}
