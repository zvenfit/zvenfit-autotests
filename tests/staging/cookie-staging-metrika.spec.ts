import { expect, test } from '@playwright/test';

import { framePath, interceptMetrika } from '../support/cookie-metrika';

test('protected staging uses its selected counter only after consent', async ({ page, context, baseURL }) => {
  const counterId = process.env.ZVENFIT_COOKIE_EXPECTED_STAGING_ID;
  if (!counterId || !/^[1-9][0-9]{0,11}$/.test(counterId)) {
    throw new Error('ZVENFIT_COOKIE_EXPECTED_STAGING_ID must identify the selected staging counter');
  }
  const frames: string[] = [];
  await context.route('**/*', route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
  await context.route(baseURL + '/api/traffic', route => route.fulfill({ status: 204 }));
  const sdk = await interceptMetrika(context);
  page.on('request', request => {
    if (new URL(request.url()).pathname === framePath) frames.push(request.url());
  });
  await page.goto('/privacy/#cookies');
  const panel = page.getByRole('region', { name: 'Настройки cookie' });
  await expect(panel).toBeVisible();
  expect(JSON.parse((await panel.getAttribute('data-cookie-consent'))!).mode).toBe('metrika');
  expect(frames).toHaveLength(0);
  expect(sdk.calls).toHaveLength(0);
  await panel.getByRole('button', { name: 'Согласен', exact: true }).click();
  await expect.poll(() => sdk.calls.length).toBe(2);
  expect(sdk.calls[1].url()).toBe(`https://mc.yandex.ru/watch/${counterId}`);
  expect(sdk.calls[1].postDataJSON()).toEqual({ url: baseURL + '/privacy/', referrer: '' });
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
  await expect(panel).toBeVisible();
  expect(sdk.calls).toHaveLength(2);
  await panel.getByRole('button', { name: 'Не согласен', exact: true }).click();
  await expect(panel).toBeHidden();
  await page.reload();
  await expect(panel).toBeVisible();
  expect(frames).toHaveLength(1);
  expect(sdk.calls).toHaveLength(2);
});
