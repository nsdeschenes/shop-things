import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {expect, test} from '@playwright/test';

import launchElectron from './launchElectron';

test('Edit validates duplicate, missing and invalid numbers and persists exact text after reopening', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-edit-'));
  const application = await launchElectron(directory, {
    SHOP_THINGS_ACCEPTANCE_SEED_CUSTOMERS: 'true',
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole('link', {name: 'Alpha One'}).click();
    await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
    await expect(page.getByRole('textbox', {name: 'Phone'})).toHaveValue(
      '+1 (902) 555-1234'
    );
    await expect(page.getByRole('combobox', {name: 'Province'})).toHaveValue('NS');
    const number = page.getByRole('textbox', {name: 'Customer number', exact: true});
    await page.getByRole('textbox', {name: 'Phone'}).fill('9025551234');
    await number.fill('1');
    await page.getByRole('textbox', {name: 'Last name'}).fill('Edited');
    await page.getByRole('button', {name: 'Save'}).click();
    await expect(
      page
        .getByRole('main')
        .getByText('Customer number is already assigned', {exact: true})
    ).toBeVisible();
    await expect(number).toHaveValue('1');
    await expect(page.getByRole('textbox', {name: 'Last name'})).toHaveValue('Edited');
    await number.fill('11');
    await page.getByRole('combobox', {name: 'Province'}).fill('ON');
    await page.getByRole('option', {name: 'ON', exact: true}).click();
    await page.getByRole('textbox', {name: 'Postal code'}).fill('aB cd');
    await page.getByRole('textbox', {name: 'Email'}).fill('Ada@example.com');
    await page.getByRole('textbox', {name: 'Balance ($)', exact: true}).fill('-12.30');
    await page.getByRole('button', {name: 'Save'}).click();
    await expect(
      page.getByRole('heading', {name: 'Customers', exact: true})
    ).toBeVisible();
    await page.getByRole('link', {name: 'Alpha Edited', exact: true}).click();
    await expect(
      page.getByRole('heading', {name: 'Alpha Edited', exact: true})
    ).toBeVisible();
    await expect(page.getByText('Customer saved', {exact: true})).toBeVisible();
    await expect(
      page.getByRole('main').getByText('Customer saved', {exact: false})
    ).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe('#/customers/2');
    await page.getByRole('link', {name: 'Back to customers'}).click();
    await expect(page.getByRole('link', {name: 'Alpha Edited'})).toBeVisible();
    await page.getByRole('link', {name: 'Numbered Three'}).click();
    await expect(
      page.getByRole('textbox', {name: 'Customer number', exact: true})
    ).toHaveValue('3');
    await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
    await number.fill('');
    await expect(number).toHaveValue('');
    await expect(page.getByRole('button', {name: 'Save'})).toBeDisabled();
    await number.press('Enter');
    await expect(
      page.getByText('Enter a positive whole customer number.', {exact: true})
    ).toBeVisible();
    await expect(number).toBeFocused();
    await number.fill('-');
    await number.press('Tab');
    await expect(page.getByRole('button', {name: 'Save'})).toBeDisabled();
    await expect(number).toHaveValue('-');
    await number.fill('7');
    await number.press('Tab');
    await page.getByRole('button', {name: 'Save'}).click();
    await expect(
      page.getByRole('heading', {name: 'Customers', exact: true})
    ).toBeVisible();
    await page.getByRole('link', {name: 'Numbered Three', exact: true}).click();
    await expect(
      page.getByRole('heading', {name: 'Numbered Three', exact: true})
    ).toBeVisible();
    await application.evaluate(
      ({dialog}, path) => {
        dialog.showOpenDialog = async () => ({canceled: false, filePaths: [path]});
      },
      join(directory, 'customers.sqlite')
    );
    expect(
      (await page.evaluate(() => Reflect.get(window, 'shopThings').database.open()))
        .status
    ).toBe('success');
    await page.getByRole('link', {name: 'Alpha Edited'}).click();
    await expect(
      page.getByRole('textbox', {name: 'Postal code', exact: true})
    ).toHaveValue('AB CD');
    await expect(page.getByRole('combobox', {name: 'Province', exact: true})).toHaveValue(
      'ON'
    );
    await expect(
      page.getByRole('textbox', {name: 'Balance ($)', exact: true})
    ).toHaveValue('-12.30');
    await page.getByRole('link', {name: 'Back to customers'}).click();
    await page.getByRole('link', {name: 'Numbered Three'}).click();
    await expect(
      page.getByRole('textbox', {name: 'Customer number', exact: true})
    ).toHaveValue('7');
  } finally {
    await application.evaluate(() => Reflect.set(globalThis, 'acceptanceDiscard', true));
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});

test('held Update freezes editing and rejects retained stale revisions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'shop-things-edit-race-'));
  const application = await launchElectron(directory, {
    SHOP_THINGS_ACCEPTANCE_SEED_CUSTOMERS: 'true',
    VITE_DEV_SERVER_URL: 'http://127.0.0.1:5179/',
  });
  try {
    const page = await application.firstWindow();
    await page.getByRole('link', {name: 'Alpha One'}).click();
    await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
    const name = page.getByRole('textbox', {name: 'First name'});
    await page.getByRole('textbox', {name: 'Phone'}).fill('9025551234');
    await name.fill('Submitted');
    await application.evaluate(() =>
      Reflect.set(globalThis, 'acceptanceFault', {
        channel: 'shop-things:customers.update',
        hold: true,
      })
    );
    await page.getByRole('button', {name: 'Save'}).click();
    await expect
      .poll(() =>
        application.evaluate(() => Reflect.get(globalThis, 'acceptanceHeldRead')?.channel)
      )
      .toBe('shop-things:customers.update');
    await expect(page.getByRole('button', {name: 'Save'})).toBeDisabled();
    await expect(name).toBeDisabled();
    await expect(
      page.getByRole('textbox', {name: 'Customer number', exact: true})
    ).toBeDisabled();
    await page.keyboard.type('Ignored');
    await page
      .getByRole('form', {name: 'Customer details', exact: true})
      .evaluate((form: HTMLFormElement) => form.requestSubmit());
    await page.getByRole('link', {name: 'Back to customers'}).click();
    await expect(
      page.getByRole('heading', {name: 'Alpha One', exact: true})
    ).toBeVisible();
    await application.evaluate(() => {
      Reflect.get(globalThis, 'acceptanceReleaseRead')();
      Reflect.set(globalThis, 'acceptanceHeldRead', null);
    });
    await expect(
      page.getByRole('heading', {name: 'Customers', exact: true})
    ).toBeVisible();
    await page.getByRole('link', {name: 'Submitted One', exact: true}).click();
    await expect(
      page.getByRole('heading', {name: 'Submitted One', exact: true})
    ).toBeVisible();
    expect(
      await application.evaluate(
        () =>
          Reflect.get(globalThis, 'acceptanceIpc').filter(
            (value: string) => value === 'shop-things:customers.update'
          ).length
      )
    ).toBe(1);
    await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
    await name.fill('Retained draft');
    const external = await page.evaluate(async () => {
      const client = Reflect.get(window, 'shopThings');
      const status = await client.database.status();
      const loaded = await client.customers.get({session: status.value.session, id: 2});
      return client.customers.update({
        reference: loaded.value.reference,
        changes: {firstName: 'External'},
      });
    });
    expect(external.status).toBe('success');
    await page.getByRole('button', {name: 'Save'}).click();
    await expect(
      page
        .getByRole('main')
        .getByText('This customer changed. Reload before editing.', {exact: true})
    ).toBeVisible();
    await expect(name).toHaveValue('Retained draft');
    await expect(page.getByRole('button', {name: 'Save'})).toBeDisabled();
    await application.evaluate(({app}) => app.quit());
    await expect(name).toBeEnabled();
    await expect(name).toHaveValue('Retained draft');
    await application.evaluate(() => Reflect.set(globalThis, 'acceptanceDiscard', true));
    await page.getByRole('link', {name: 'Back to customers'}).click();
    await expect(page.getByText('3 results', {exact: true})).toBeVisible();
  } finally {
    await application.evaluate(() => {
      Reflect.get(globalThis, 'acceptanceReleaseRead')?.();
      Reflect.set(globalThis, 'acceptanceDiscard', true);
    });
    await application.close();
    await rm(directory, {recursive: true, force: true});
  }
});

test('Chromium preview edits temporary saved records with exact contact and number drafts', async ({
  page,
}) => {
  await page.goto('/?preview=true#/customers/new');
  await page.getByRole('textbox', {name: 'First name'}).fill('Temporary');
  await page.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('link', {name: 'Add customer'}).click();
  await page.getByRole('textbox', {name: 'First name'}).fill('Other');
  await page.getByRole('button', {name: 'Save'}).click();
  await page.getByRole('link', {name: 'Temporary', exact: true}).click();
  const number = page.getByRole('textbox', {name: 'Customer number', exact: true});
  await expect(number).toHaveValue('1');
  await number.fill('-');
  await number.press('Tab');
  await expect(page.getByRole('button', {name: 'Save'})).toBeDisabled();
  await expect(number).toHaveValue('-');
  await page.getByRole('link', {name: 'Back to customers'}).click();
  await expect(page.getByRole('button', {name: 'Stay'})).toBeFocused();
  await page.keyboard.press('Enter');
  await number.fill('42');
  await page.getByRole('combobox', {name: 'Province'}).fill('ON');
  await page.getByRole('option', {name: 'ON', exact: true}).click();
  await page.getByRole('textbox', {name: 'Postal code'}).fill('aB cd');
  await page.getByRole('textbox', {name: 'First name'}).fill('Edited');
  await page.getByRole('button', {name: 'Save'}).click();
  await expect(page.getByRole('heading', {name: 'Customers', exact: true})).toBeVisible();
  await page.getByRole('link', {name: 'Edited', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Edited', exact: true})).toBeVisible();
  await expect(
    page.getByRole('textbox', {name: 'Customer number', exact: true})
  ).toHaveValue('42');
  await expect(page.getByRole('textbox', {name: 'Postal code', exact: true})).toHaveValue(
    'AB CD'
  );
  await page.getByRole('link', {name: 'Back to customers'}).click();
  const search = page.getByRole('textbox', {name: 'Search customers'});
  const other = page.getByRole('link', {name: 'Other', exact: true});
  await expect(other).toBeVisible();
  await search.fill('1');
  await search.press('Enter');
  await expect(page.getByRole('heading', {name: 'No Matching Customers'})).toBeVisible();
  await expect(page.getByRole('link', {name: 'Edited', exact: true})).toHaveCount(0);
  await search.fill('42');
  await search.press('Enter');
  await expect(page.getByRole('link', {name: 'Edited', exact: true})).toBeVisible();
  await expect(other).toHaveCount(0);
});

test('successful customer saves show a success toast and return to the list', async ({
  page,
}, testInfo) => {
  await page.goto('/?preview=true#/customers/new');
  await expect(page.getByRole('button', {name: 'Save', exact: true})).toBeDisabled();
  await page.getByRole('textbox', {name: 'First name'}).fill('Toast customer');
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Customers', exact: true})).toBeVisible();
  await expect(page.getByText('Customer saved', {exact: true})).toBeVisible();
  await expect(
    page.getByRole('main').getByText('Customer saved', {exact: false})
  ).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('#/customers');
  await page.getByRole('region', {name: 'Notifications'}).focus();
  await page.getByLabel('Dismiss notification').click();
  await page.getByRole('link', {name: 'Toast customer', exact: true}).click();
  await page.getByRole('textbox', {name: 'First name'}).fill('Updated customer');
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Customers', exact: true})).toBeVisible();
  await expect(page.getByText('Customer saved', {exact: true})).toBeVisible();
  await expect(
    page.getByRole('main').getByText('Customer saved', {exact: false})
  ).toHaveCount(0);
  await expect(
    page.getByRole('link', {name: 'Updated customer', exact: true})
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#/customers');
  await page
    .getByRole('dialog', {name: 'Customer saved', exact: true})
    .screenshot({path: testInfo.outputPath('success-toast.png')});
});

test('saving keeps the customer form and buttons stable until redirecting', async ({
  page,
}) => {
  await page.goto('/?preview=true#/customers/new');
  await page.getByRole('textbox', {name: 'First name'}).fill('Layout customer');
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(
    page
      .getByRole('region', {name: 'Notifications'})
      .getByText('Customer saved', {exact: true})
  ).toBeVisible();
  await page.getByLabel('Dismiss notification').click();
  await page.getByRole('link', {name: 'Layout customer', exact: true}).click();
  await page.getByRole('textbox', {name: 'City'}).fill('Saved city');
  await page.getByRole('button', {name: 'Save', exact: true}).hover();
  const editor = page
    .getByRole('main')
    .getByRole('form', {name: 'Customer details', exact: true});
  await editor.evaluate(form => {
    const initialTop = form.getBoundingClientRect().top;
    const actions = [...form.closest('main')!.querySelectorAll('button')];
    const buttons = ['Save', 'Delete customer'].map(name => {
      const button = actions.find(action => action.textContent?.trim() === name);
      if (!button) {
        throw new Error(`Missing customer action ${name}`);
      }

      return button;
    });
    const backgrounds = buttons.map(button => getComputedStyle(button).backgroundColor);
    const samples = {
      busy: 0,
      maxShift: 0,
      remounted: false,
      buttonRemounted: false,
      buttonChangedColour: false,
    };
    const observer = new MutationObserver(() => {
      if (location.hash === '#/customers') {
        observer.disconnect();
        return;
      }

      if (buttons.every(button => button.getAttribute('aria-busy') === 'true')) {
        samples.busy++;
      }

      samples.maxShift = Math.max(
        samples.maxShift,
        Math.abs(form.getBoundingClientRect().top - initialTop)
      );
      samples.remounted ||= !form.isConnected;
      samples.buttonRemounted ||= buttons.some(button => !button.isConnected);
      samples.buttonChangedColour ||= buttons.some(
        (button, index) => getComputedStyle(button).backgroundColor !== backgrounds[index]
      );
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    Reflect.set(window, 'saveLayout', {samples, observer});
  });
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(
    page
      .getByRole('region', {name: 'Notifications'})
      .getByText('Customer saved', {exact: true})
  ).toBeVisible();
  const layout = await page.evaluate(() => {
    const {samples, observer} = Reflect.get(window, 'saveLayout');
    observer.disconnect();
    return samples;
  });
  expect(layout.busy).toBeGreaterThan(0);
  expect(layout.remounted).toBe(false);
  expect(layout.buttonRemounted).toBe(false);
  expect(layout.buttonChangedColour).toBe(false);
  expect(layout.maxShift).toBeLessThanOrEqual(0.5);
  expect(new URL(page.url()).hash).toBe('#/customers');
});
