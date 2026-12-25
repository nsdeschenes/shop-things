import {mkdtemp, readFile, writeFile, rm, mkdir, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {expect, test} from '@playwright/test';

import launch from './launchElectron.js';

const activeLabel = /Active database:/;

test('database startup shows loading, first launch cancellation is silent, Create persists and remembered Open returns', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-database-'));
  const path = join(directory, 'created.sqlite');
  let application = await launch(directory, {
    SHOP_THINGS_ACCEPTANCE_DELAY_STARTUP: 'true',
  });
  try {
    const page = await application.firstWindow();
    await expect(page.getByRole('status', {name: 'Loading application'})).toBeVisible();
    await expect(page.getByRole('banner')).toBeVisible();
    await expect(page.getByRole('banner').getByText('Shop Things')).toBeVisible();
    await expect(page.getByRole('button', {name: 'Database', exact: true})).toHaveCount(
      0
    );
    await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceReleaseStartup')()
    );
    await expect(page.getByRole('heading', {name: 'Set Up Your Database'})).toBeVisible();
    await expect(page.getByRole('button', {name: 'Database', exact: true})).toHaveCount(
      0
    );
    await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceFiles').push({hold: true})
    );
    await page.getByRole('button', {name: 'Create database', exact: true}).click();
    await expect(page.getByRole('status', {name: 'Loading database'})).toBeVisible();
    await expect
      .poll(() =>
        application.evaluate(() => Reflect.get(globalThis, 'acceptancePickerHeld'))
      )
      .toBe(true);
    await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceReleasePicker')()
    );
    await expect(page.getByRole('status', {name: 'Loading database'})).toHaveCount(0);
    await expect(page.getByRole('heading', {name: 'Set Up Your Database'})).toBeVisible();
    await expect(page.getByRole('alertdialog', {includeHidden: true})).toHaveCount(0);
    await application.evaluate(
      (_electron, path) =>
        Reflect.get(globalThis, 'acceptanceFiles').push({path, hold: true}),
      path
    );
    await page.getByRole('button', {name: 'Create database', exact: true}).click();
    await expect(page.getByRole('status', {name: 'Loading database'})).toBeVisible();
    await expect(
      page.getByRole('button', {name: 'Open database', exact: true})
    ).toBeDisabled();
    await expect
      .poll(() =>
        application.evaluate(() => Reflect.get(globalThis, 'acceptancePickerHeld'))
      )
      .toBe(true);
    await application.evaluate(() =>
      Reflect.get(globalThis, 'acceptanceReleasePicker')()
    );
    await expect(
      page.getByRole('heading', {name: 'Customers', exact: true})
    ).toBeVisible();
    await expect(page.getByText('Database created.', {exact: true})).toBeVisible();
    await expect(page.getByRole('status', {name: 'Loading database'})).toHaveCount(0);
    await expect(page.getByText('created.sqlite')).toBeVisible();
    await expect(
      page.getByRole('banner').getByRole('link', {name: 'Database settings', exact: true})
    ).toBeVisible();
    await page.getByRole('link', {name: 'Database settings'}).click();
    await expect(page.getByRole('heading', {name: 'Database Settings'})).toBeVisible();
    await page.getByText('File location', {exact: true}).click();
    await expect(page.getByText(path, {exact: true})).toBeVisible();
    expect(JSON.parse(await readFile(join(directory, 'database.json'), 'utf8'))).toEqual({
      path,
    });
    await application.close();
    application = await launch(directory);
    const reopened = await application.firstWindow();
    await expect(
      reopened.getByRole('heading', {name: 'Customers', exact: true})
    ).toBeVisible();
    await expect(reopened.getByText('created.sqlite')).toBeVisible();
  } finally {
    await application.evaluate(() => {
      Reflect.get(globalThis, 'acceptanceReleaseStartup')?.();
      Reflect.get(globalThis, 'acceptanceReleasePicker')?.();
    });
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});

test('database remembered recovery Retry never creates a missing file and Open recovers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-database-'));
  try {
    const application = await launch(directory, {
      SHOP_THINGS_ACCEPTANCE_SEED_CUSTOMERS: 'true',
    });
    try {
      await expect(
        (await application.firstWindow()).getByText('3 results', {exact: true})
      ).toBeVisible();
    } finally {
      await application.close();
    }

    const missing = join(directory, 'missing.sqlite');
    await writeFile(join(directory, 'database.json'), JSON.stringify({path: missing}));
    const recovery = await launch(directory);
    try {
      const page = await recovery.firstWindow();
      await expect(page.getByRole('heading', {name: 'Recover Database'})).toBeVisible();
      await expect(page.getByRole('button', {name: 'Database', exact: true})).toHaveCount(
        0
      );
      await expect(
        page.getByText('Failed remembered file: missing.sqlite')
      ).toBeVisible();
      await expect(page.getByText(activeLabel)).toHaveCount(0);
      // Hold the real Retry result after its handler finishes, before the renderer settles.
      await recovery.evaluate(() =>
        Reflect.set(globalThis, 'acceptanceFault', {
          channel: 'shop-things:database.retry',
          hold: true,
        })
      );
      try {
        await page.getByRole('button', {name: 'Retry remembered database'}).click();
        await expect
          .poll(() =>
            recovery.evaluate(
              () => Reflect.get(globalThis, 'acceptanceHeldRead')?.channel
            )
          )
          .toBe('shop-things:database.retry');
        await expect(page.getByRole('status', {name: 'Loading database'})).toBeVisible();
      } finally {
        await recovery.evaluate(() =>
          Reflect.get(globalThis, 'acceptanceReleaseRead')?.()
        );
      }

      await expect(page.getByRole('status', {name: 'Loading database'})).toHaveCount(0);
      await expect(access(missing)).rejects.toMatchObject({code: 'ENOENT'});
      await recovery.evaluate(
        (_electron, path) => Reflect.get(globalThis, 'acceptanceFiles').push({path}),
        join(directory, 'customers.sqlite')
      );
      await page.getByRole('button', {name: 'Open database', exact: true}).click();
      await expect(page.getByText('3 results', {exact: true})).toBeVisible();
      await expect(page.getByText('Database opened.', {exact: true})).toBeVisible();
    } finally {
      await recovery.close();
    }
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('database failed candidates preserve settings, active file and existing destination', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-database-'));
  const application = await launch(directory, {
    SHOP_THINGS_ACCEPTANCE_SEED_CUSTOMERS: 'true',
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole('link', {name: 'Database settings'}).click();
    await expect(page.getByRole('heading', {name: 'Database Settings'})).toBeVisible();
    const before = await page.evaluate(
      async () => (await Reflect.get(window, 'shopThings').database.status()).value
    );
    const existing = join(directory, 'existing.sqlite');
    await writeFile(existing, 'existing bytes');
    await application.evaluate(() => Reflect.set(globalThis, 'acceptanceDiscard', true));
    async function select(action: string, path?: string) {
      await application.evaluate(
        (_electron, path) => Reflect.get(globalThis, 'acceptanceFiles').push({path}),
        path
      );
      await page.getByRole('button', {name: action, exact: true}).click();
      await expect(page.getByRole('status', {name: 'Loading database'})).toHaveCount(0);
      await expect(page.getByRole('heading', {name: 'Database Settings'})).toBeVisible();
      expect(new URL(page.url()).hash).toBe('#/settings/database');
      expect(
        await page.evaluate(
          async () => (await Reflect.get(window, 'shopThings').database.status()).value
        )
      ).toEqual(before);
    }

    await select('Open database');
    await expect(page.getByRole('alertdialog', {includeHidden: true})).toHaveCount(0);
    await select('Create database', existing);
    await expect(
      page
        .getByRole('alertdialog', {includeHidden: true})
        .getByText(
          'A file already exists at this destination. Choose another name or location.'
        )
    ).toBeVisible();
    expect(await readFile(existing, 'utf8')).toBe('existing bytes');
    await select('Open database', existing);
    await expect(page.getByRole('alertdialog', {includeHidden: true})).toContainText(
      'supported'
    );
    await rm(join(directory, 'database.json'));
    await mkdir(join(directory, 'database.json'));
    await select('Create database', join(directory, 'candidate.sqlite'));
    await expect(page.getByRole('alertdialog', {includeHidden: true})).toContainText(
      'permissions'
    );
    await expect(
      page.getByRole('button', {name: 'Open database', exact: true})
    ).toBeEnabled();
  } finally {
    await application.evaluate(() => Reflect.set(globalThis, 'acceptanceDiscard', true));
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});
