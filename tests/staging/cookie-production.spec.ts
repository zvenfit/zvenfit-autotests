import { expect, test, type BrowserContext } from '@playwright/test';
import path from 'node:path';

import { framePath, interceptMetrika } from '../support/cookie-metrika';

const production = 'https://zvenfit.ru';
const staging = 'https://staging.zvenfit.ru';
const key = 'zvenfit_cookie_consent';
const policyPath = '/privacy/';
const webflowCss = /^https:\/\/storage\.yandexcloud\.net\/zvenfit\/v2\/css\/(?:normalize|webflow)\.min\.css(?:\?.*)?$/;

async function serveBuilds(context: BrowserContext, origin: string, initial: string) {
  let current = initial;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST' && url.href === staging + '/api/traffic') return route.fulfill({ status: 204 });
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
  const settings = page.getByRole('button', { name: 'Изменить выбор', exact: true });
  const inactive = page.getByText('Яндекс Метрика на сайте отключена.', { exact: true });
  const views: string[] = [];
  await context.route('https://example.invalid/traffic', route => {
    views.push(route.request().postDataJSON().url);
    return route.fulfill({ status: 204 });
  });
  const agree = region.getByRole('button', { name: 'Согласен', exact: true });

  await context.addCookies(['107738850', '111578297'].map(id => ({
    name: '_ym_visorc_' + id, value: 'legacy', url: production + '/',
  })));
  await page.goto(production + policyPath);
  await expect.poll(() => views.length).toBe(1);
  await expect(page.getByText(/Технический счётчик работает без собственных cookie/)).toBeVisible();
  expect((await context.cookies(production)).filter(cookie => cookie.name.startsWith('_ym_visorc_'))).toEqual([]);
  await expect(inactive).toBeVisible();
  await expect(settings).toHaveCount(0);
  await expect(agree).toHaveCount(0);
  expect(frames).toHaveLength(0);

  select('ZVENFIT_COOKIE_PRODUCTION_ON_DIST');
  await page.reload();
  await expect(agree).toBeVisible();
  expect(sdk.calls).toHaveLength(0);
  await agree.click();
  await expect.poll(() => sdk.calls.length).toBe(2);
  expect(sdk.calls[1].url()).toBe('https://mc.yandex.ru/watch/90123451');
  expect(sdk.calls[1].postDataJSON()).toEqual({ url: production + policyPath, referrer: '' });
  const saved = await page.evaluate(key => localStorage.getItem(key), key);
  expect(JSON.parse(saved!)).toMatchObject({ choice: 'allow' });

  select('ZVENFIT_COOKIE_PRODUCTION_OFF_DIST');
  await page.reload();
  await expect(inactive).toBeVisible();
  await expect(settings).toHaveCount(0);
  await expect(agree).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(saved);
  await expect.poll(() => views).toEqual(Array(3).fill(production + policyPath));
  expect(frames).toHaveLength(1);
  expect(sdk.calls).toHaveLength(2);
});

test('the fixed menu leaves policy headings visible with analytics disabled', async ({ page, context }) => {
  await serveBuilds(context, production, 'ZVENFIT_COOKIE_PRODUCTION_OFF_DIST');
  const assets = process.env.ZVENFIT_COOKIE_WEBFLOW_ASSETS;
  if (!assets) throw new Error('ZVENFIT_COOKIE_WEBFLOW_ASSETS must point to the local Webflow CDN files');
  await context.route(webflowCss, route => route.fulfill({ path: path.join(assets, path.basename(new URL(route.request().url()).pathname)) }));
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    for (const [anchor, title] of [['cookies', 'О cookie и аналитике'], ['lead-consent', 'Данные заявки на сайте']]) {
      await page.goto(production + policyPath + '#' + anchor);
      const heading = page.getByRole('heading', { name: title, exact: true });
      const header = (await page.locator('.menu3').first().boundingBox())!;
      await expect(heading).toBeInViewport();
      await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height);
    }
  }
});

test('staging profile switch rejects an old document and its saved fixture choice', async ({ page, context }) => {
  const select = await serveBuilds(context, staging, 'ZVENFIT_COOKIE_STAGING_FIXTURE_DIST');
  const sdk = await interceptMetrika(context);
  const region = page.getByRole('region', { name: 'Настройки cookie', includeHidden: true });
  const agree = region.getByRole('button', { name: 'Согласен', exact: true });
  await page.goto(staging);
  await expect(agree).toBeVisible();
  const fixtureVersion = JSON.parse((await region.getAttribute('data-cookie-consent'))!).version;
  select('ZVENFIT_COOKIE_STAGING_REAL_DIST');
  const oldFrame = page.waitForResponse(response => new URL(response.url()).pathname === framePath);
  await agree.click();
  await oldFrame;
  await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0, { timeout: 6500 });
  expect(sdk.calls).toHaveLength(0);
  const saved = await page.evaluate(key => localStorage.getItem(key), key);
  expect(JSON.parse(saved!)).toMatchObject({ choice: 'allow', version: fixtureVersion });

  await page.reload();
  await expect(agree).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  expect(sdk.calls).toHaveLength(0);
  await agree.click();
  await expect.poll(() => sdk.calls.length).toBe(2);
  expect(sdk.calls[1].url()).toBe('https://mc.yandex.ru/watch/90123452');
  const realVersion = JSON.parse((await region.getAttribute('data-cookie-consent'))!).version;
  expect(realVersion).not.toBe(fixtureVersion);
  expect(JSON.parse((await page.evaluate(key => localStorage.getItem(key), key))!)).toMatchObject({ version: realVersion });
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
  await expect(page.getByRole('link', { name: 'Политика конфиденциальности', exact: true }).first()).toBeVisible();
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

test('staging cleans its own cookie while keeping the parent-domain cookie', async ({ page, context }) => {
  await serveBuilds(context, staging, 'ZVENFIT_COOKIE_STAGING_REAL_DIST');
  await context.addCookies([
    { name: '_ym_uid', value: 'shared', domain: '.zvenfit.ru', path: '/' },
    { name: '_ym_uid', value: 'staging', url: staging + '/' },
  ]);
  await page.goto(staging);
  await page.getByRole('button', { name: 'Не согласен', exact: true }).click();
  await expect.poll(async () => (await context.cookies(staging)).filter(cookie => cookie.name === '_ym_uid')
    .map(({ domain, value }) => ({ domain, value }))).toEqual([{ domain: '.zvenfit.ru', value: 'shared' }]);
});

for (const delay of ['SDK load', 'hit dispatch']) {
  test(`consent expiring during ${delay} prevents SDK init and hit`, async ({ page, context }) => {
    await serveBuilds(context, staging, 'ZVENFIT_COOKIE_STAGING_REAL_DIST');
    const sdk = await interceptMetrika(context);
    await page.clock.install();
    await page.goto(staging);
    const raw = await page.getByRole('region', { name: 'Настройки cookie' }).getAttribute('data-cookie-consent');
    const { version, durationMs } = JSON.parse(raw!);
    const release = delay === 'SDK load' ? sdk.holdLoad() : null;
    if (!release) {
      await page.addInitScript(() => {
        if (window === window.top) return;
        window.addEventListener('message', function capture(event) {
          if (event.data?.type !== 'zvenfit:analytics:hit') return;
          event.stopImmediatePropagation();
          document.documentElement.dataset.hitHeld = 'true';
          window.addEventListener('cookie-test-release-hit', () => {
            window.removeEventListener('message', capture, true);
            const { data, origin, source } = event;
            window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
          }, { once: true });
        }, true);
      });
    }
    await page.evaluate(({ key, version, durationMs }) => {
      const expiresAt = Date.now() + 60_000;
      localStorage.setItem(key, JSON.stringify({ choice: 'allow', version, expiresAt, decidedAt: expiresAt - durationMs }));
    }, { key, version, durationMs });
    await page.reload();
    const frame = page.frameLocator(`iframe[src="${framePath}"]`).locator('html');
    await expect.poll(() => sdk.calls.length).toBe(1);
    if (!release) await expect(frame).toHaveAttribute('data-hit-held', 'true');
    // Move the clocks without firing timers in the parent, so the frame has to check expiry itself.
    await page.clock.setSystemTime(new Date(Date.now() + 120_000));
    if (release) release();
    else await frame.evaluate(() => window.dispatchEvent(new Event('cookie-test-release-hit')));
    await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0, { timeout: 10_000 });
    expect(sdk.commands).toEqual([]);
    expect(sdk.calls.map(request => request.method())).toEqual(['GET']);
  });
}
