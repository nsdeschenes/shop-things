import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {expect, test, type ElectronApplication, type Page} from '@playwright/test';

import launchElectron from './launchElectron.js';

export const seededTest = test.extend<{
  customerEnv: Record<string, string>;
  profile: {directory: string; env: Record<string, string>};
  application: ElectronApplication;
}>({
  customerEnv: {},
  profile: async ({customerEnv}, provide) => {
    const directory = await mkdtemp(join(tmpdir(), 'shop-things-customers-'));
    try {
      await provide({
        directory,
        env: {SHOP_THINGS_ACCEPTANCE_SEED_CUSTOMERS: 'true', ...customerEnv},
      });
    } finally {
      await rm(directory, {recursive: true, force: true});
    }
  },
  application: async ({profile}, provide) => {
    const application = await launchElectron(profile.directory, profile.env);
    try {
      await provide(application);
    } finally {
      try {
        await application.evaluate(() => {
          Reflect.get(globalThis, 'acceptanceReleaseRead')?.();
          Reflect.set(globalThis, 'acceptanceDiscard', true);
        });
      } finally {
        await application.close();
      }
    }
  },
  page: async ({application}, provide) => {
    await provide(await application.firstWindow());
  },
});

export const devEnv = {VITE_DEV_SERVER_URL: 'http://127.0.0.1:5179/'};
export const devTest = seededTest.extend({customerEnv: devEnv});

type CustomerChannel =
  `shop-things:customers.${'list' | 'get' | 'create' | 'update' | 'delete'}`;

export async function holdRead(
  application: ElectronApplication,
  channel: CustomerChannel
) {
  await application.evaluate((_, channel) => {
    Reflect.set(globalThis, 'acceptanceFault', {channel, hold: true});
  }, channel);
}

export async function waitForHeldRead(
  application: ElectronApplication,
  channel: CustomerChannel
) {
  await expect
    .poll(() =>
      application.evaluate(() => Reflect.get(globalThis, 'acceptanceHeldRead')?.channel)
    )
    .toBe(channel);
}

export async function releaseRead(application: ElectronApplication) {
  await application.evaluate(() => Reflect.get(globalThis, 'acceptanceReleaseRead')());
}

export async function queueCustomerDatabase(
  application: ElectronApplication,
  directory: string
) {
  await application.evaluate(
    (_, path) => Reflect.get(globalThis, 'acceptanceFiles').push({path}),
    join(directory, 'customers.sqlite')
  );
}

export function ipcCount(
  application: ElectronApplication,
  channel: CustomerChannel
): Promise<number> {
  return application.evaluate(
    (_, channel) =>
      Reflect.get(globalThis, 'acceptanceIpc').filter(
        (value: string) => value === channel
      ).length,
    channel
  );
}

export async function updateCustomerExternally(page: Page) {
  const result = await page.evaluate(async () => {
    const client = Reflect.get(window, 'shopThings');
    const state = await client.database.status();
    const record = await client.customers.get({session: state.value.session, id: 2});
    return client.customers.update({
      reference: record.value.reference,
      changes: {firstName: 'External'},
    });
  });
  expect(result.status).toBe('success');
  return result.value;
}

export async function deleteCustomerExternally(page: Page) {
  const result = await page.evaluate(async () => {
    const client = Reflect.get(window, 'shopThings');
    const state = await client.database.status();
    const record = await client.customers.get({session: state.value.session, id: 2});
    return client.customers.delete({reference: record.value.reference});
  });
  expect(result.status).toBe('success');
}

export async function confirmDeletion(page: Page) {
  const dialog = page.getByRole('dialog', {name: 'Delete Customer?', exact: true});
  await expect(dialog).toBeHidden();
  await page
    .getByRole('main')
    .getByRole('button', {name: 'Delete customer', exact: true})
    .click();
  await dialog.getByRole('button', {name: 'Delete customer', exact: true}).click();
}
