import { expect, test, type BrowserContext } from '@playwright/test';
import path from 'node:path';

import { framePath, interceptMetrika } from '../support/cookie-metrika';

const production = 'https://zvenfit.ru';
const staging = 'https://staging.zvenfit.ru';
const key = 'zvenfit_cookie_consent';

async function serveBuilds(context: BrowserContext, origin: string, initial: string) {
  let current = initial;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (route.request().method() === 'POST' && url.pathname === framePath) return route.fulfill({ status: 204 });
    const root = process.env[current];
    if (!root) throw new Error(`Missing build directory ${current}`);
    const filename = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    return route.fulfill({ path: path.join(root, filename) });
  });
  return (build: string) => { current = build; };
}

test('production_activation_defaults_off on the canonical origin, including rollback', async ({ page, context }) => {
  const select = await serveBuilds(context, production, 'ZVENFIT_COOKIE_PRODUCTION_OFF_DIST');
  const sdk = await interceptMetrika(context);
  const frames: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === framePath) frames.push(request.url());
  });
  const region = page.getByRole('region', { name: 'Настройки cookie', includeHidden: true });
  const settings = page.getByRole('link', { name: 'Настройки cookie', exact: true }).first();
  const agree = region.getByRole('button', { name: 'Согласен', exact: true });

  await page.goto(production);
  await settings.click();
  await expect(region.getByRole('status')).toHaveText('Аналитика на сайте отключена.');
  await expect(agree).toHaveCount(0);
  expect(frames).toHaveLength(0);

  select('ZVENFIT_COOKIE_PRODUCTION_ON_DIST');
  await page.reload();
  await expect(agree).toBeVisible();
  expect(sdk.calls).toHaveLength(0);
  await agree.click();
  await expect.poll(() => sdk.calls.length).toBe(2);
  expect(sdk.calls[1].url()).toBe('https://mc.yandex.ru/watch/90123451');
  expect(sdk.calls[1].postDataJSON()).toEqual({ url: production + '/', referrer: '' });
  const saved = await page.evaluate(key => localStorage.getItem(key), key);
  expect(JSON.parse(saved!)).toMatchObject({ choice: 'allow' });

  select('ZVENFIT_COOKIE_PRODUCTION_OFF_DIST');
  await page.reload();
  await settings.click();
  await expect(region.getByRole('status')).toHaveText('Аналитика на сайте отключена.');
  await expect(agree).toHaveCount(0);
  await expect(region.getByRole('link', { name: 'О cookie и аналитике' })).toHaveAttribute('href', '/privacy/#cookies');
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(saved);
  expect(frames).toHaveLength(1);
  expect(sdk.calls).toHaveLength(2);
});

test('staging profile switch rejects an old document and its saved fixture choice', async ({ page, context }) => {
  const select = await serveBuilds(context, staging, 'ZVENFIT_COOKIE_STAGING_FIXTURE_DIST');
  const sdk = await interceptMetrika(context);
  const region = page.getByRole('region', { name: 'Настройки cookie', includeHidden: true });
  const agree = region.getByRole('button', { name: 'Согласен', exact: true });
  await page.goto(staging);
  await expect(agree).toBeVisible();
  select('ZVENFIT_COOKIE_STAGING_REAL_DIST');
  const oldFrame = page.waitForResponse(response => new URL(response.url()).pathname === framePath);
  await agree.click();
  await oldFrame;
  await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0, { timeout: 6500 });
  expect(sdk.calls).toHaveLength(0);
  const saved = await page.evaluate(key => localStorage.getItem(key), key);
  expect(JSON.parse(saved!)).toMatchObject({ choice: 'allow', version: 'fixture:review' });

  await page.reload();
  await expect(agree).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(saved);
  expect(sdk.calls).toHaveLength(0);
  await agree.click();
  await expect.poll(() => sdk.calls.length).toBe(2);
  expect(sdk.calls[1].url()).toBe('https://mc.yandex.ru/watch/90123452');
  expect(JSON.parse((await page.evaluate(key => localStorage.getItem(key), key))!)).toMatchObject({ version: 'metrika:review' });
});

test('controlled SDK error leaves the site working and does not retry', async ({ page, context }) => {
  await serveBuilds(context, staging, 'ZVENFIT_COOKIE_STAGING_REAL_DIST');
  const sdk = await interceptMetrika(context);
  sdk.failLoad();
  await page.clock.install();
  const frames: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === framePath) frames.push(request.method());
  });
  await page.goto(staging);
  await page.getByRole('button', { name: 'Согласен', exact: true }).click();
  await expect.poll(() => sdk.calls.length).toBe(1);
  await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Настройки cookie', exact: true }).first()).toBeVisible();
  sdk.restoreLoad();
  await page.clock.runFor(15_000);
  expect(frames).toEqual(['GET']);
  expect(sdk.calls.map(request => request.method())).toEqual(['GET']);
  await page.goto(staging + '/privacy/');
  await expect.poll(() => sdk.calls.length).toBe(3);
  await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0);
  expect(frames).toEqual(['GET', 'GET']);
  expect(sdk.calls.map(request => request.method())).toEqual(['GET', 'GET', 'POST']);
});
