import {once} from 'node:events';
import {mkdtemp, rm, stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {expect, test} from '@playwright/test';

import launchElectron from './launchElectron';

for (const parameter of ['', '?preview=false', '?preview=TRUE', '?preview=empty']) {
  test(`browser disables preview with ${parameter || 'no switch'}`, async ({page}) => {
    await page.goto(`/${parameter}#/customers`);
    await expect(page.getByText('Application unavailable', {exact: true})).toBeVisible();
    await expect(page.getByRole('link', {name: 'Add customer'})).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Add customer'})).toHaveCount(0);
  });
}

test('explicit preview survives routing and reload without native storage', async ({
  page,
}) => {
  await page.goto('/?preview=true#/customers/new');
  await expect(
    page.getByText('Browser preview — temporary data', {exact: false})
  ).toBeVisible();
  await expect(page.getByRole('button', {name: 'Database', exact: true})).toHaveCount(0);
  await expect(page.getByRole('combobox', {name: 'Simulation result'})).toHaveCount(0);
  await expect(
    page.getByRole('button', {name: 'Simulate remembered-file failure'})
  ).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Save'})).toBeDisabled();
  await expect(page.getByRole('textbox', {name: 'First name'})).toBeEnabled();
  await page.getByRole('link', {name: 'Customer records Shop Things'}).click();
  await expect(page.getByRole('heading', {name: 'Customers', exact: true})).toBeVisible();
  await page.getByRole('link', {name: 'Database settings'}).click();
  await expect(page.getByRole('heading', {name: 'Database Settings'})).toBeVisible();
  for (const name of [
    'Create database',
    'Open database',
    'Back up database',
    'Restore backup',
    'Import customers',
    'Export all customers',
  ]) {
    await expect(page.getByRole('button', {name, exact: true})).toBeDisabled();
  }

  await expect(page.getByRole('button', {name: 'Retry remembered database'})).toHaveCount(
    0
  );
  expect(new URL(page.url()).searchParams.get('preview')).toBe('true');
  await page.reload();
  await expect(
    page.getByText('Browser preview — temporary data', {exact: false})
  ).toBeVisible();
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual(
    [0, 0]
  );
});

for (const development of [true, false]) {
  test(`real Electron ${development ? 'development resource' : 'bundled HTML'} bootstrap`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'shop-things-renderer-'));
    const developmentUrl = 'http://127.0.0.1:5179/';
    const application = await launchElectron(directory, {
      SHOP_THINGS_ACCEPTANCE_DENY_HANDSHAKE: 'true',
      VITE_DEV_SERVER_URL: development ? developmentUrl : '',
    });
    const requests: string[] = [];
    const destination = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.end('Unexpected navigation');
    });
    try {
      const page = await application.firstWindow();
      await expect(page.getByText('Live mode', {exact: false})).toHaveCount(0);
      await expect(
        page.getByRole('heading', {name: 'Set Up Your Database', exact: true})
      ).toBeVisible();
      expect(
        await application.evaluate(() => Reflect.get(globalThis, 'acceptanceIpc'))
      ).toEqual(
        expect.arrayContaining([
          'shop-things:document',
          'shop-things:state-subscribe',
          'shop-things:draft-register',
          'shop-things:database.status',
        ])
      );
      const messages = await application.evaluate(() =>
        Reflect.get(globalThis, 'acceptanceIpc')
      );
      expect(messages.indexOf('shop-things:state-subscribe')).toBeLessThan(
        messages.indexOf('shop-things:database.status')
      );
      expect(messages.indexOf('shop-things:draft-register')).toBeLessThan(
        messages.indexOf('shop-things:database.status')
      );
      const url = new URL(page.url());
      url.hash = '';
      expect(url.href).toBe(
        development
          ? developmentUrl
          : new URL('../packages/electron/dist/renderer/index.html', import.meta.url).href
      );
      url.search = '?preview=true';
      url.hash = '/customers/new';
      await application.evaluate(async ({BrowserWindow}, destination) => {
        await BrowserWindow.getAllWindows()[0]!.loadURL(destination);
      }, url.href);
      await expect(page.getByText('Live mode', {exact: false})).toHaveCount(0);
      await expect(
        page.getByRole('heading', {name: 'Set Up Your Database', exact: true})
      ).toBeVisible();
      await expect(page.getByRole('textbox', {name: 'First name'})).toHaveCount(0);
      await page.reload();
      await expect(
        page.getByRole('heading', {name: 'Set Up Your Database'})
      ).toBeVisible();
      await once(destination.listen(0, '127.0.0.1'), 'listening');
      const address = destination.address();
      if (!address || typeof address === 'string') {
        throw new Error('Navigation destination did not bind.');
      }

      const origin = `http://127.0.0.1:${address.port}`;
      const before = page.url();
      await application.evaluate(({BrowserWindow}) => {
        const contents = BrowserWindow.getAllWindows()[0]!.webContents;
        contents.on('did-create-window', () => {
          Reflect.set(globalThis, 'unexpectedWindow', true);
        });
        // Observe the decision after the production listener has run.
        contents.on('will-frame-navigate', event => {
          if (event.isMainFrame) {
            Reflect.set(globalThis, 'navigationDecision', {
              url: event.url,
              denied: event.defaultPrevented,
            });
          }
        });
      });
      expect(
        await page.evaluate(url => window.open(url) === null, `${origin}/popup`)
      ).toBe(true);
      await page.evaluate(url => {
        location.href = url;
      }, `${origin}/navigate`);
      await expect
        .poll(() =>
          application.evaluate(() => Reflect.get(globalThis, 'navigationDecision'))
        )
        .toEqual({url: `${origin}/navigate`, denied: true});
      expect(
        await application.evaluate(() => Reflect.has(globalThis, 'unexpectedWindow'))
      ).toBe(false);
      expect(application.windows()).toHaveLength(1);
      expect(requests).toEqual([]);
      expect(
        await application.evaluate(({BrowserWindow}) =>
          BrowserWindow.getAllWindows()[0]!.webContents.getURL()
        )
      ).toBe(before);
      expect(
        await application.evaluate(({BrowserWindow}) =>
          BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(
            'document.querySelector("h1").textContent'
          )
        )
      ).toBe('Set Up Your Database');
      const protectedStatus = await application.evaluate(({BrowserWindow}) =>
        BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(
          'window.shopThings.database.status()'
        )
      );
      expect(protectedStatus.status).toBe('success');
    } finally {
      await destination[Symbol.asyncDispose]();
      await application.close();
      await rm(directory, {recursive: true, force: true});
    }
  });
}

test('failed live handshake never enters preview and Retry restores live registration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-renderer-retry-'));
  const application = await launchElectron(directory, {
    SHOP_THINGS_ACCEPTANCE_DENY_HANDSHAKE: 'always',
    VITE_DEV_SERVER_URL: 'http://127.0.0.1:5179/?preview=true',
  });
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole('button', {name: 'Retry'})).toBeVisible();
    await expect(page.getByText('Live mode', {exact: false})).toHaveCount(0);
    await expect(page.getByText('Browser preview', {exact: false})).toHaveCount(0);
    await application.evaluate(() => {
      Reflect.set(globalThis, 'acceptanceDenyHandshake', null);
    });
    await page.getByRole('button', {name: 'Retry'}).click();
    await expect(
      page.getByRole('heading', {name: 'Set Up Your Database', exact: true})
    ).toBeVisible();
  } finally {
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});
test('actual newer database notification wins over a delayed startup status response', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-renderer-order-'));
  const databasePath = join(directory, 'created.sqlite');
  const application = await launchElectron(directory, {
    SHOP_THINGS_ACCEPTANCE_DELAY_STATUS: 'true',
    SHOP_THINGS_ACCEPTANCE_CREATE_PATH: databasePath,
    VITE_DEV_SERVER_URL: 'http://127.0.0.1:5179/',
  });
  try {
    const page = await application.firstWindow();
    await expect
      .poll(() =>
        application.evaluate(() => Reflect.get(globalThis, 'acceptanceStatusDelayed'))
      )
      .toBe(true);
    await expect(page.getByRole('status', {name: 'Loading application'})).toBeVisible();
    await expect(page.getByRole('banner').getByText('Shop Things')).toBeVisible();
    const created = await page.evaluate(async () => {
      const bridge = Reflect.get(window, 'shopThings');
      return bridge.database.create();
    });
    expect(created.status).toBe('success');
    expect(created.value.selectedPath).toBe(databasePath);
    expect((await stat(databasePath)).size).toBeGreaterThan(0);
    // Database controls wait for startup status while the header remains visible.
    await expect(page.getByText('created.sqlite', {exact: true})).toHaveCount(0);
    const held = await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceHeldStatus')
    );
    expect(held.value.version).toBeLessThan(created.value.version);
    expect(held.value.available).toBe(false);
    await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceReleaseStatus')()
    );
    await expect(
      page.getByRole('heading', {name: 'Customers', exact: true})
    ).toBeVisible();
    await expect(page.getByText('created.sqlite', {exact: true})).toBeVisible();
    const messages = await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceIpc')
    );
    expect(messages).toContain('shop-things:state-subscribe');
    expect(messages).toContain('shop-things:database.status');
    expect(messages.indexOf('shop-things:state-subscribe')).toBeLessThan(
      messages.indexOf('shop-things:database.status')
    );
  } finally {
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});
