import {expect, type Page} from '@playwright/test';

export default async function openSavedPreviewCustomer(page: Page, name: string) {
  await page.goto('/?preview=true');
  await page.getByRole('link', {name: 'Add customer'}).click();
  await page.getByRole('textbox', {name: 'First name'}).fill(name);
  await page.getByRole('button', {name: 'Save', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Customers', exact: true})).toBeVisible();
  await page.getByRole('link', {name, exact: true}).click();
  await expect(page.getByRole('heading', {name, exact: true})).toBeVisible();
  await page.getByRole('textbox', {name: 'Customer number', exact: true}).waitFor();
}
