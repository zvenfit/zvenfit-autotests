import { expect, test, type BrowserContext, type Page, type Request } from '@playwright/test';
import path from 'node:path';

import { ApplicationPage } from '../../pages/application.page';
import { fulfillJson, installLeadRuntimeConfig, installScheduleRuntimeConfig, scheduleResponse } from '../support/api-stubs';
import { createResourceFilter } from '../support/network';

const key = 'zvenfit_cookie_consent';
const policyPath = '/privacy/#cookies';
const framePath = '/js/cookie-analytics-frame.html';
const protocol = 'zvenfit:analytics:';
const optional = /cookie-analytics-frame|googletagmanager|google-analytics|top(?:-fwz\d+)?\.mail\.ru|mc\.yandex\.ru|api-maps\.yandex\.ru|fonts\.bunny\.net|cdn\.jsdelivr\.net\/fontsource/;
const region = (page: Page) => page.getByRole('region', { name: 'Настройки cookie', includeHidden: true });
const agree = (page: Page) => page.getByRole('button', { name: 'Согласен', exact: true });
const refuse = (page: Page) => page.getByRole('button', { name: 'Не согласен', exact: true, includeHidden: true });
const legacySettings = (page: Page) => page.getByRole('button', { name: 'Изменить выбор', exact: true, includeHidden: true });
const policyLink = (page: Page) => page.getByRole('link', { name: 'Политика конфиденциальности', exact: true }).first();
const inlinePolicy = (page: Page) => region(page).getByRole('link', { name: 'cookie и похожие технологии', exact: true });
const isFrame = (request: Request) => new URL(request.url()).pathname === framePath;
const frame = (page: Page) => page.locator(`iframe[src="${framePath}"]`);
const frameRuntime = /\/_astro\/cookie-analytics-frame\.[^/]+\.js$/;
const webflowAssets = /^https:\/\/storage\.yandexcloud\.net\/zvenfit\/v2\/(?:css\/(?:normalize|webflow)\.min\.css|js\/(?:jquery-3\.5\.1\.min|webflow)\.js)(?:\?.*)?$/;

function trafficEndpoint(baseURL: string) {
  return new URL(baseURL).hostname === '127.0.0.1' ? 'http://localhost:3000/traffic' : new URL('/api/traffic', baseURL).href;
}

function collectTraffic(context: BrowserContext, baseURL: string) {
  const endpoint = trafficEndpoint(baseURL);
  const views: Request[] = [];
  context.on('request', request => {
    if (request.url() === endpoint) views.push(request);
  });
  return views;
}

function collectOptional(context: BrowserContext) {
  const requests: Request[] = [];
  context.on('request', request => {
    if (optional.test(request.url())) requests.push(request);
  });
  return requests;
}

async function interceptHit(context: BrowserContext) {
  const hits: Request[] = [];
  await context.route(`**${framePath}`, async route => {
    if (route.request().method() === 'POST') {
      hits.push(route.request());
      await route.fulfill({ status: 204 });
    } else {
      await route.fallback();
    }
  });
  return hits;
}

async function fixture(page: Page, path = '/') {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  const config = JSON.parse((await region(page).getAttribute('data-cookie-consent'))!);
  expect(config.mode).toBe('fixture');
  return config as { mode: string; version: string; durationMs: number; origin: string; attemptBase: number };
}

async function clearSiteStorage(page: Page) {
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
}

async function holdNextFrame(page: Page, pattern: string | RegExp = `**${framePath}`, fail = false) {
  let release = () => {};
  let started = () => {};
  const ready = new Promise<void>(resolve => { started = resolve; });
  const untilReleased = new Promise<void>(resolve => { release = resolve; });
  await page.route(pattern, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    started();
    await untilReleased;
    await (fail ? route.abort('failed') : route.fallback()).catch(() => {});
  });
  return { ready, release };
}

test.beforeEach(async ({ context, baseURL }) => {
  const allowed = createResourceFilter(baseURL!, {
    allowExternalDocuments: false,
    allowLayoutResources: true,
    allowRuntimeResources: true,
  });
  await context.route('**/*', route => {
    const request = route.request();
    return allowed(request.url(), request.resourceType()) ? route.fallback() : route.abort();
  });
  // The real script includes the full URL. Never send synthetic query strings to the staging logs.
  await context.route(trafficEndpoint(baseURL!), route => route.fulfill({ status: 204 }));
  if (new URL(baseURL!).hostname === '127.0.0.1') {
    const assets = process.env.ZVENFIT_COOKIE_WEBFLOW_ASSETS;
    if (!assets) throw new Error('ZVENFIT_COOKIE_WEBFLOW_ASSETS must point to the local Webflow CDN files');
    await context.route(webflowAssets, route => {
      const filename = path.basename(new URL(route.request().url()).pathname);
      return route.fulfill({ path: path.join(assets, filename) });
    });
  }
});

async function holdReady(page: Page) {
  await page.addInitScript(type => {
    if (window !== window.top) return;
    function capture(event: MessageEvent) {
      if (event.origin !== 'null' || event.data?.type !== type) return;
      event.stopImmediatePropagation();
      document.documentElement.dataset.readyHeld = 'true';
      window.addEventListener('cookie-test-release-ready', () => {
        window.removeEventListener('message', capture, true);
        const { data, origin, source } = event;
        window.dispatchEvent(new MessageEvent('message', { data, origin, source }));
      }, { once: true });
    }
    window.addEventListener('message', capture, true);
  }, protocol + 'ready');
}

test('one technical page view per document, independent of the consent decision', async ({ page, context, baseURL }) => {
  const views = collectTraffic(context, baseURL!);
  const optionalRequests = collectOptional(context);
  const hits = await interceptHit(context);
  await fixture(page);
  await expect.poll(() => views.length).toBe(1);
  await refuse(page).click();
  await expect(region(page)).toBeHidden();
  expect(views).toHaveLength(1);

  await fixture(page, '/privacy/');
  await expect.poll(() => views.length).toBe(2);
  expect(optionalRequests).toHaveLength(0);
  await agree(page).click();
  await expect.poll(() => hits.length).toBe(1);
  await expect(frame(page)).toHaveCount(0);
  expect(views).toHaveLength(2);

  await page.reload();
  await expect.poll(() => hits.length).toBe(2);
  await expect(frame(page)).toHaveCount(0);
  await expect.poll(() => views.length).toBe(3);
  const payloads = views.map(view => view.postDataJSON());
  expect(views.map(view => view.method())).toEqual(['POST', 'POST', 'POST']);
  expect(payloads.map(view => view.url)).toEqual(['/', '/privacy/', '/privacy/'].map(path => new URL(path, baseURL).href));
  for (const view of payloads) {
    expect(view).toEqual({
      page_view_id: expect.stringMatching(/.+/), url: expect.any(String), referrer: expect.any(String), webdriver: true,
    });
  }
  expect(new Set(payloads.map(view => view.page_view_id)).size).toBe(3);
});

test('404 has no technical page view', async ({ page, context, baseURL }) => {
  const views = collectTraffic(context, baseURL!);
  await page.goto('/404.html');
  await expect(page).toHaveTitle(/Страница не найдена/);
  expect(views).toHaveLength(0);
});

test('decision_record_fail_closed', async ({ page, context }) => {
  const requests = collectOptional(context);
  const { version, durationMs } = await fixture(page);
  await expect(region(page)).toBeVisible();
  await expect(region(page)).not.toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('heading', { level: 1 }).click();
  await expect(region(page)).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  await refuse(page).click();
  await expect(region(page)).toBeHidden();
  await page.reload();
  await expect(region(page)).toBeVisible();
  await fixture(page, '/privacy/');
  await expect(region(page)).toBeVisible();

  for (const kind of ['broken', 'wrongVersion', 'expired', 'extra']) {
    await page.evaluate(({ key, kind, version, durationMs }) => {
      const decidedAt = Date.now() - (kind === 'expired' ? durationMs : 100);
      const record = { version: kind === 'wrongVersion' ? 'old' : version, decidedAt,
        expiresAt: decidedAt + durationMs, choice: 'allow', ...(kind === 'extra' ? { extra: true } : {}) };
      localStorage.setItem(key, kind === 'broken' ? '{' : JSON.stringify(record));
    }, { key, kind, version, durationMs });
    await page.reload();
    await expect(region(page)).toBeVisible();
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  }
  expect(requests).toHaveLength(0);
});

test('decision_storage_failure_fail_closed when read is blocked', async ({ page, context }) => {
  const requests = collectOptional(context);
  await page.addInitScript(key => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (this === localStorage && name === key) throw new Error('blocked read');
      return read.call(this, name);
    };
  }, key);
  await fixture(page, '/forma-dlya-zayavki/');
  await expect(region(page).getByRole('status')).toContainText('Не удалось проверить');
  await agree(page).click();
  await expect(region(page).getByRole('status')).toContainText('Не удалось сохранить');
  await expect(page.getByLabel('Имя', { exact: true })).toBeEditable();
  await page.reload();
  await expect(region(page).getByRole('status')).toContainText('Не удалось проверить');
  await refuse(page).click();
  await expect(region(page)).toBeHidden();
  expect(requests).toHaveLength(0);
});

test('refusal closes the banner without Web Locks', async ({ page, context }) => {
  const requests = collectOptional(context);
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { get: () => undefined }));
  await fixture(page);
  await refuse(page).click();
  await expect(region(page)).toBeHidden();
  await page.reload();
  await expect(region(page)).toBeVisible();
  expect(requests).toHaveLength(0);
});

test('a read failure after saving allow prevents collection in the current document', async ({ page, context }) => {
  const hits = await interceptHit(context);
  await fixture(page);
  await page.evaluate(key => {
    const { getItem, setItem } = Storage.prototype;
    let saved = false;
    Storage.prototype.getItem = function (name) {
      if (this === localStorage && name === key && saved) throw new Error('blocked check after commit');
      return getItem.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      setItem.call(this, name, value);
      if (this === localStorage && name === key && JSON.parse(value)?.choice === 'allow') saved = true;
    };
  }, key);
  await agree(page).click();
  await expect(region(page).getByRole('status')).toContainText('Не удалось проверить');
  expect(hits).toHaveLength(0);
  await page.reload();
  await expect(region(page)).toBeHidden();
  await expect.poll(() => hits.length).toBe(1);
});

test('decision_storage_failure_fail_closed for saved allow and failed withdrawal', async ({ page, context }) => {
  const requests = collectOptional(context);
  const { version, durationMs } = await fixture(page);
  await page.evaluate(({ key, version, durationMs }) => {
    const decidedAt = Date.now();
    localStorage.setItem(key, JSON.stringify({ version, choice: 'allow', decidedAt, expiresAt: decidedAt + durationMs }));
  }, { key, version, durationMs });
  await page.addInitScript(key => {
    const write = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (name, value) {
      if (this === localStorage && name === key) throw new Error('blocked write');
      write.call(this, name, value);
    };
    Storage.prototype.removeItem = function (name) {
      if (this === localStorage && name === key) throw new Error('blocked removal');
      remove.call(this, name);
    };
  }, key);
  await page.reload();
  await expect(region(page).getByRole('status')).toContainText('Не удалось проверить');
  await refuse(page).click();
  await expect(region(page)).toBeHidden();
  await page.evaluate(key => navigator.locks.request(key, () => undefined), key);
  expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBe('pending-deny');
  await page.goto('/forma-dlya-zayavki/');
  await expect(region(page)).toBeVisible();
  expect(requests).toHaveLength(0);
});

test('decision_storage_failure_fail_closed in a fresh tab after read-back and rollback fail', async ({ page, context }) => {
  const requests = collectOptional(context);
  await fixture(page);
  await page.evaluate(key => {
    const { getItem, setItem, removeItem } = Storage.prototype;
    let written = false;
    Storage.prototype.getItem = function(name) {
      if (this === localStorage && name === key && written) throw new Error('blocked read-back');
      return getItem.call(this, name);
    };
    Storage.prototype.setItem = function(name, value) {
      if (this === localStorage && name === key) {
        if (written) throw new Error('blocked replacement');
        written = true;
      }
      setItem.call(this, name, value);
    };
    Storage.prototype.removeItem = function(name) {
      if (this === localStorage && name === key && written) throw new Error('blocked removal');
      removeItem.call(this, name);
    };
  }, key);
  await agree(page).click();
  await expect(region(page).getByRole('status')).toContainText('Не удалось сохранить');

  const next = await context.newPage();
  await fixture(next, '/privacy/');
  await expect(agree(next)).toBeVisible();
  expect(await next.evaluate(key => [localStorage.getItem(key), sessionStorage.getItem(key)], key)).toEqual([null, null]);
  await expect(frame(next)).toHaveCount(0);
  expect(requests).toHaveLength(0);
});

test('analytics_payload_allowlist strips sensitive and duplicate values and referrer headers', async ({ page, context }) => {
  const requests = collectOptional(context);
  const hits = await interceptHit(context);
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('zvenfit_attribution', 'synthetic-legacy');
    sessionStorage.setItem('zvenfit_attribution', 'synthetic-legacy');
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name === 'zvenfit_attribution') throw new Error('legacy data read');
      return read.call(this, name);
    };
  });
  const errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  const referrer = 'https://referrer.example.test/campaign?personal=synthetic-referrer#fragment';
  await page.goto('/?utm_source=fixture&utm_medium=browser&utm_medium=browser&utm_campaign=approved&utm_content=unknown&gclid=synthetic-click&phone=synthetic-phone', {
    referer: referrer,
  });
  const sameOrigin = page.waitForRequest(request => new URL(request.url()).pathname === '/robots.txt');
  await page.evaluate(() => fetch('/robots.txt').then(response => response.text()));
  expect((await (await sameOrigin).allHeaders()).referer).toBe(new URL('/', page.url()).href);
  expect(requests).toHaveLength(0);
  await agree(page).click();
  await expect.poll(() => hits.length).toBe(1);
  expect(hits[0].postDataJSON()).toEqual({ path: '/', referrerOrigin: 'https://referrer.example.test',
    utm: { utm_source: 'fixture', utm_campaign: 'approved' } });
  const relevant = requests.filter(request => isFrame(request) || request.url().includes('/_astro/cookie-analytics-frame.'));
  expect(relevant.length).toBeGreaterThanOrEqual(3);
  for (const request of relevant) {
    const headers = await request.allHeaders();
    expect(headers.referer).toBeUndefined();
    expect(request.url()).not.toMatch(/synthetic-|utm_|gclid/);
  }
  expect(errors).toEqual([]);
});

test('one_hit_no_preconsent_replay across form submission, choices and reload', async ({ page, context }) => {
  const hits = await interceptHit(context);
  await installLeadRuntimeConfig(page);
  await page.route('https://api.local.test/lead', route => {
    expect(route.request().postDataJSON()).not.toHaveProperty('utm');
    return fulfillJson(route, 202, { ok: true, lead_id: 'local-only' });
  });
  const application = new ApplicationPage(page);
  await fixture(page, '/forma-dlya-zayavki/?utm_source=fixture');
  await application.fill();
  await application.submit.click();
  await expect(application.success).toBeVisible();
  expect(hits).toHaveLength(0);
  await agree(page).evaluate(button => { const action = button as HTMLButtonElement; action.click(); action.click(); });
  await expect.poll(() => hits.length).toBe(1);
  await page.reload();
  await expect.poll(() => hits.length).toBe(2);
  await expect(region(page)).toBeHidden();
  expect(hits.map(request => request.postDataJSON().path)).toEqual(['/forma-dlya-zayavki/', '/forma-dlya-zayavki/']);
});

test('clearing browser storage resets a denial and stops a loading frame in another tab', async ({ page, context }) => {
  const hits = await interceptHit(context);
  await fixture(page, policyPath);
  await refuse(page).click();
  await expect(region(page)).toBeHidden();
  await clearSiteStorage(page);
  await page.reload();
  await expect(agree(page)).toBeVisible();
  const other = await context.newPage();
  await fixture(other, policyPath);
  await page.bringToFront();
  const held = await holdNextFrame(page);
  await agree(page).click();
  await held.ready;
  try {
    await clearSiteStorage(other);
    await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0);
    await expect(agree(page)).toBeVisible();
  } finally {
    held.release();
  }
  expect(hits).toHaveLength(0);
});

test('withdrawal_races_and_tabs: no cross-tab retroactive allow and withdrawal before hit', async ({ page, context }) => {
  const hits = await interceptHit(context);
  const other = await context.newPage();
  const refusingTab = await context.newPage();
  await holdReady(page);
  await fixture(page, '/forma-dlya-zayavki/');
  await page.getByLabel('Имя', { exact: true }).fill('Синтетическая заявка');
  await fixture(refusingTab, policyPath);
  await fixture(other, policyPath);
  await other.bringToFront();
  await agree(other).click();
  await expect.poll(() => hits.length).toBe(1);
  await expect(region(page)).toBeHidden();
  expect(hits).toHaveLength(1);
  await clearSiteStorage(other);
  await expect(agree(page)).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem('zvenfit_attribution', 'legacy');
    sessionStorage.setItem('zvenfit_attribution', 'legacy');
    document.cookie = 'zvenfit_attr=legacy; Path=/';
  });
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
  const time = Date.now();
  await page.clock.install({ time });
  await page.clock.pauseAt(time + 60_000);
  // The early cross-tab signal must stop the frame while its deadline is paused.
  await agree(page).evaluate(button => (button as HTMLButtonElement).click());
  await expect(region(page)).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-ready-held', 'true');
  const loaded = page.frames().find(candidate => candidate.url().endsWith(framePath));
  expect(await loaded?.evaluate(() => document.referrer)).toBe('');
  await refuse(refusingTab).evaluate(button => (button as HTMLButtonElement).click());
  await expect(frame(page)).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('cookie-test-release-ready')));
  await expect(page.getByLabel('Имя', { exact: true })).toHaveValue('Синтетическая заявка');
  expect(await page.evaluate(() => [localStorage.getItem('zvenfit_attribution'), sessionStorage.getItem('zvenfit_attribution')])).toEqual([null, null]);
  expect((await context.cookies()).map(cookie => cookie.name)).not.toContain('zvenfit_attr');
  expect(hits).toHaveLength(1);
});

test('withdrawal_races_and_tabs: a live ready rechecks the stored choice before sending hit', async ({ page, context }) => {
  const requests = collectOptional(context);
  await interceptHit(context);
  await holdReady(page);
  const time = Date.now();
  await page.clock.install({ time });
  await page.clock.pauseAt(time + 60_000);
  await fixture(page);
  await agree(page).evaluate(button => (button as HTMLButtonElement).click());
  await expect(page.locator('html')).toHaveAttribute('data-ready-held', 'true');
  await expect(frame(page)).toHaveCount(1);
  await page.evaluate(key => {
    localStorage.removeItem(key);
    window.dispatchEvent(new Event('cookie-test-release-ready'));
  }, key);
  await expect(frame(page)).toHaveCount(0);
  expect(requests.filter(isFrame).map(request => request.method())).toEqual(['GET']);
});

for (const phase of ['start', 'hit']) {
  test(`withdrawal_races_and_tabs: deny waits for a queued ${phase} to finish or be cancelled`, async ({ page, context }) => {
    const requests = collectOptional(context);
    await interceptHit(context);
    const other = await context.newPage();
    const time = Date.now();
    await page.clock.install({ time });
    await page.clock.pauseAt(time + 60_000);
    await page.addInitScript(type => {
      if (window === window.top) {
        // Simulate a tab where early withdrawal notifications are unavailable.
        Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
        return;
      }
      window.addEventListener('message', event => {
        if (event.source !== window.parent || event.data?.type !== type) return;
        event.stopImmediatePropagation();
        document.documentElement.dataset.commandHeld = 'true';
      }, true);
    }, protocol + phase);
    await fixture(other, policyPath);
    await fixture(page);
    await page.bringToFront();
    await agree(page).evaluate(button => (button as HTMLButtonElement).click());
    await expect(page.frameLocator(`iframe[src="${framePath}"]`).locator('html'))
      .toHaveAttribute('data-command-held', 'true');

    await refuse(other).evaluate(button => (button as HTMLButtonElement).click());
    await expect.poll(() => other.evaluate(async key => {
      const { held, pending } = await navigator.locks.query();
      return {
        held: held?.filter(lock => lock.name === key).length,
        pending: pending?.some(lock => lock.name === key),
        choice: JSON.parse(localStorage.getItem(key)!).choice,
      };
    }, key)).toEqual({ held: 1, pending: true, choice: 'allow' });
    await expect(frame(page)).toHaveCount(1);

    await page.clock.runFor(5001);
    await expect(frame(page)).toHaveCount(0);
    await expect(region(other)).toBeHidden();
    await expect.poll(() => other.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    expect(requests.filter(isFrame).map(request => request.method())).toEqual(['GET']);
  });
}

test('withdrawal_races_and_tabs: an in-flight POST is the last request', async ({ page, context }) => {
  const requests = collectOptional(context);
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await context.route(`**${framePath}`, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await held;
    await route.fulfill({ status: 204 }).catch(() => {});
  });
  const refusingTab = await context.newPage();
  await fixture(refusingTab, policyPath);
  await fixture(page, policyPath);
  await page.bringToFront();
  try {
    const post = page.waitForRequest(request => isFrame(request) && request.method() === 'POST');
    await agree(page).click();
    await post;
    await expect(frame(page)).toHaveCount(1);
    await refuse(refusingTab).evaluate(button => (button as HTMLButtonElement).click());
    await expect(frame(page)).toHaveCount(0);
  } finally {
    release();
  }
  await fixture(page, '/privacy/');
  await expect(region(page)).toBeVisible();
  expect(requests.filter(isFrame).map(request => request.method())).toEqual(['GET', 'POST']);
});

test('withdrawal_races_and_tabs: failed write and removal still stop another tab', async ({ page, context }) => {
  const hits = await interceptHit(context);
  const other = await context.newPage();
  const refusingTab = await context.newPage();
  await fixture(refusingTab, policyPath);
  await holdReady(other);
  await fixture(page, policyPath);
  await page.bringToFront();
  await agree(page).click();
  await expect.poll(() => hits.length).toBe(1);
  await fixture(other);
  await other.bringToFront();
  await expect(other.locator('html')).toHaveAttribute('data-ready-held', 'true');
  await refusingTab.evaluate(key => {
    const { setItem, removeItem } = Storage.prototype;
    Storage.prototype.setItem = function(name, value) {
      if (this === localStorage && name === key) throw Error('blocked write');
      setItem.call(this, name, value);
    };
    Storage.prototype.removeItem = function(name) {
      if (this === localStorage && name === key) throw Error('blocked removal');
      removeItem.call(this, name);
    };
  }, key);
  await refuse(refusingTab).evaluate(button => (button as HTMLButtonElement).click());
  await expect(frame(other)).toHaveCount(0);
  await other.evaluate(() => window.dispatchEvent(new Event('cookie-test-release-ready')));
  await fixture(other, '/privacy/');
  await expect(region(other).getByRole('status')).toContainText('Не удалось проверить');
  expect(hits).toHaveLength(1);
});

test('withdrawal_races_and_tabs: a queued saved-allow check cannot replace a newer deny', async ({ page, context }) => {
  const hits = await interceptHit(context);
  await fixture(page, policyPath);
  const acceptingTab = await context.newPage();
  await fixture(acceptingTab);
  await agree(acceptingTab).click();
  await expect.poll(() => hits.length).toBe(1);
  await page.evaluate(async key => {
    await new Promise<void>(locked => {
      void navigator.locks.request(key, () => new Promise<void>(release => {
        window.addEventListener('cookie-test-release-lock', () => release(), { once: true });
        locked();
      }));
    });
  }, key);
  const reader = await context.newPage();
  try {
    await refuse(page).evaluate(button => (button as HTMLButtonElement).click());
    await fixture(reader);
    await expect.poll(() => reader.evaluate(async key =>
      (await navigator.locks.query()).pending?.filter(lock => lock.name === key).length, key)).toBeGreaterThanOrEqual(2);
    await expect(frame(reader)).toHaveCount(0);
  } finally {
    await page.evaluate(() => window.dispatchEvent(new Event('cookie-test-release-lock')));
  }
  await expect.poll(() => reader.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  await fixture(reader, '/privacy/');
  await expect(region(reader)).toBeVisible();
  expect(hits).toHaveLength(1);
});

test('withdrawal_races_and_tabs: reload recovers a pending deny before reading a saved allow', async ({ page, context }) => {
  const hits = await interceptHit(context);
  await context.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', { value: undefined });
  });
  const other = await context.newPage();
  await fixture(other);
  await fixture(page, policyPath);
  await other.bringToFront();
  await agree(other).click();
  await expect.poll(() => hits.length).toBe(1);
  await expect(frame(other)).toHaveCount(0);

  await other.evaluate(async key => {
    await new Promise<void>(locked => {
      void navigator.locks.request(key, () => new Promise<void>(release => {
        window.addEventListener('cookie-test-release-lock', () => release(), { once: true });
        locked();
      }));
    });
  }, key);
  try {
    await refuse(page).evaluate(button => (button as HTMLButtonElement).click());
    await expect.poll(() => page.evaluate(async key =>
      (await navigator.locks.query()).pending?.some(lock => lock.name === key), key)).toBe(true);
    await page.reload({ waitUntil: 'load' });
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).choice, key)).toBe('allow');
    await expect(frame(page)).toHaveCount(0);
  } finally {
    await other.evaluate(() => window.dispatchEvent(new Event('cookie-test-release-lock')));
  }
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
  await expect(region(page)).toBeVisible();
  expect(await page.evaluate(key => sessionStorage.getItem(key), key)).toBeNull();
  await expect(frame(page)).toHaveCount(0);
  expect(hits).toHaveLength(1);

  await clearSiteStorage(page);
  await page.reload();
  await expect(agree(page)).toBeVisible();
  expect(hits).toHaveLength(1);
  await agree(page).click();
  await expect.poll(() => hits.length).toBe(2);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).choice, key)).toBe('allow');
});

test('frame_ignores_unsigned_context_and_bad_messages', async ({ page, context }) => {
  const hits = await interceptHit(context);
  await page.goto(framePath);
  await page.evaluate(prefix => window.postMessage({ type: prefix + 'start', attempt: 1, page: { path: '/', utm: {}, referrerOrigin: null } }, '*'), protocol);
  expect(hits).toHaveLength(0);
  const { attemptBase } = await fixture(page);
  await page.evaluate(async ({ framePath, protocol, attemptBase }) => {
    const frame = document.createElement('iframe');
    frame.sandbox.add('allow-scripts');
    frame.src = framePath;
    const loaded = new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }));
    document.body.append(frame);
    await loaded;
    const payload = { path: '/', utm: {}, referrerOrigin: null };
    const expiresAt = Date.now() + 1000;
    frame.contentWindow!.postMessage({ type: protocol + 'hit', attempt: attemptBase + 1 }, '*');
    frame.contentWindow!.postMessage({ type: protocol + 'start', attempt: attemptBase + 1, expiresAt, page: { ...payload, path: '/arbitrary/' } }, '*');
    frame.contentWindow!.postMessage({ type: protocol + 'start', attempt: attemptBase + 1, expiresAt, page: { ...payload, extra: true } }, '*');
    frame.contentWindow!.postMessage({ type: protocol + 'start', attempt: attemptBase + 1, expiresAt, page: payload }, '*');
    frame.contentWindow!.postMessage({ type: protocol + 'hit', attempt: attemptBase + 2 }, '*');
    frame.contentWindow!.postMessage({ type: protocol + 'hit', attempt: attemptBase + 1 }, '*');
    frame.contentWindow!.postMessage({ type: protocol + 'hit', attempt: attemptBase + 1 }, '*');
  }, { framePath, protocol, attemptBase });
  await expect.poll(() => hits.length).toBe(1);
  expect(hits[0].postDataJSON()).toEqual({ path: '/', utm: {}, referrerOrigin: null });
});

test('analytics_timeout_leaves_site_working with form and schedule', async ({ page, context }) => {
  const requests = collectOptional(context);
  const hits = await interceptHit(context);
  await page.clock.install();
  await installLeadRuntimeConfig(page);
  await installScheduleRuntimeConfig(page);
  await page.route('https://api.local.test/lead', route => fulfillJson(route, 202, { ok: true, lead_id: 'local-only' }));
  await page.route('https://api.local.test/schedule*', route => fulfillJson(route, 200, scheduleResponse(route.request().url())));
  await page.setViewportSize({ width: 390, height: 850 });
  await fixture(page);
  const held = await holdNextFrame(page);
  await agree(page).click();
  await held.ready;
  try {
    const menu = page.locator('.w-dropdown-toggle').first();
    await menu.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await menu.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await page.clock.runFor(5001);
    await expect(frame(page)).toHaveCount(0);
  } finally {
    held.release();
  }
  await page.unroute(`**${framePath}`);
  await page.clock.runFor(15_000);
  expect(hits).toHaveLength(0);
  expect(requests.filter(isFrame).map(request => request.method())).toEqual(['GET']);
  const script = await holdNextFrame(page, frameRuntime, true);
  await fixture(page, '/forma-dlya-zayavki/');
  await script.ready;
  try {
    const application = new ApplicationPage(page);
    await application.fill();
    await application.submit.click();
    await expect(application.success).toBeVisible();
  } finally {
    script.release();
  }
  await expect(frame(page)).toHaveCount(0, { timeout: 6500 });
  await page.clock.runFor(15_000);
  expect(hits).toHaveLength(0);
  expect(requests.filter(isFrame).map(request => request.method())).toEqual(['GET', 'GET']);
  await page.unroute(frameRuntime);
  await page.goto('/raspisanie/');
  await expect(page.getByText('Пилатес на реформере', { exact: true }).first()).toBeVisible();
  await expect.poll(() => hits.length).toBe(1);
  await expect(frame(page)).toHaveCount(0);
  expect(requests.filter(isFrame).map(request => request.method())).toEqual(['GET', 'GET', 'GET', 'POST']);
});

test.describe('no_optional_requests_without_js', () => {
  test.use({ javaScriptEnabled: false });
  test('static fallback after a saved allow and on a clean document', async ({ page, context, baseURL }) => {
    const views = collectTraffic(context, baseURL!);
    const requests = collectOptional(context);
    const { version, durationMs } = await fixture(page, '/forma-dlya-zayavki/');
    await expect(region(page)).toBeHidden();
    await expect(legacySettings(page)).toHaveCount(0);
    await expect(page.getByRole('link', { name: /Позвонить по телефону/ }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Открыть на Яндекс Картах' }).first()).toBeVisible();
    await page.evaluate(({ key, version, durationMs }) => {
      const decidedAt = Date.now();
      localStorage.setItem(key, JSON.stringify({ version, choice: 'allow', decidedAt, expiresAt: decidedAt + durationMs }));
    }, { key, version, durationMs });
    await page.goto('/raspisanie/');
    await expect(page.getByRole('link', { name: 'мобильное приложение', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'позвоните администратору', exact: true })).toBeVisible();
    await expect(policyLink(page)).toHaveAttribute('href', '/privacy/');
    await page.goto((await policyLink(page).getAttribute('href'))!);
    await expect(page.getByRole('heading', { name: 'О cookie и аналитике' })).toBeVisible();
    await expect(legacySettings(page)).toHaveCount(0);
    expect(requests).toHaveLength(0);
    expect(views).toHaveLength(0);
  });
});

for (const width of [320, 390, 1440]) {
  test(`main_paths_at_320_with_keyboard, ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await fixture(page, '/forma-dlya-zayavki/');
    const accept = (await agree(page).boundingBox())!;
    const decline = (await refuse(page).boundingBox())!;
    const panel = (await region(page).boundingBox())!;
    expect(accept.width).toBeCloseTo(decline.width, 0);
    expect(accept.height).toBe(decline.height);
    expect(decline.height).toBeGreaterThanOrEqual(44);
    expect(decline.x + decline.width).toBeLessThanOrEqual(panel.x + panel.width);
    expect(decline.y).toBe(accept.y);
    await expect(region(page).getByRole('button')).toHaveCount(2);
    const header = (await page.locator('.menu3').boundingBox())!;
    expect(panel.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(panel.y + panel.height).toBeLessThanOrEqual(850);
    await page.getByLabel('Имя', { exact: true }).focus();
    await expect(region(page)).toHaveCSS('position', 'static');
    await expect(page.locator('body')).toHaveCSS('padding-bottom', '0px');
    await page.getByLabel('Имя', { exact: true }).blur();
    await expect(region(page)).toHaveCSS('position', 'fixed');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    if (width <= 390) {
      expect((await agree(page).boundingBox())!.y).toBeLessThan((await refuse(page).boundingBox())!.y);
    }
    await expect(page.getByLabel('Имя', { exact: true })).toBeEditable();
    await expect(legacySettings(page)).toHaveCount(0);
    await expect(inlinePolicy(page)).toHaveAttribute('href', policyPath);
    await expect(region(page).getByRole('link')).toHaveCount(1);
    await inlinePolicy(page).click();
    await expect(page).toHaveURL(/\/privacy\/#cookies$/);
    const notice = page.getByRole('region', { name: 'О cookie и аналитике' });
    await expect(notice).toContainText('удалите данные этого сайта в настройках браузера');
    await expect.poll(async () => (await notice.boundingBox())!.y).toBeGreaterThanOrEqual(
      (await page.locator('.menu3').boundingBox())!.height,
    );
    await expect(notice.getByRole('link', { name: 'zvenfit-reception@yandex.ru' })).toHaveAttribute('href', 'mailto:zvenfit-reception@yandex.ru');
    await expect(legacySettings(page)).toHaveCount(0);
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await inlinePolicy(page).focus();
    await page.keyboard.press('Tab');
    await expect(agree(page)).toBeFocused();
    expect(await agree(page).evaluate(element => element.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Tab');
    await expect(refuse(page)).toBeFocused();
    expect(await refuse(page).evaluate(element => element.matches(':focus-visible'))).toBe(true);
    await page.keyboard.press('Enter');
    await expect(region(page)).toBeHidden();
    await expect(page.locator('body')).toHaveCSS('padding-bottom', '0px');
  });
}


test('main_paths_at_320_with_keyboard: open mobile menu and schedule remain unobstructed', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 850 });
  await page.goto('/');
  const toggle = page.locator('.w-dropdown-toggle').first();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(region(page)).toHaveCSS('position', 'fixed');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const menu = page.locator('.w-dropdown-list').first();
  await expect(menu).toBeVisible();
  await expect(region(page)).toHaveCSS('position', 'static');
  const menuBox = (await menu.boundingBox())!;
  const panelBox = (await region(page).boundingBox())!;
  expect(panelBox.y).toBeGreaterThanOrEqual(menuBox.y + menuBox.height);
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(region(page)).toHaveCSS('position', 'fixed');

  await installScheduleRuntimeConfig(page);
  await page.route('https://api.local.test/schedule*', route => fulfillJson(route, 200, scheduleResponse(route.request().url())));
  await page.goto('/raspisanie/');
  await expect(page.getByText('Пилатес на реформере', { exact: true }).first()).toBeVisible();
  const header = (await page.locator('.menu3').boundingBox())!;
  expect((await region(page).boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height);
  for (const width of [320, 390, 480, 640, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(page.getByRole('link', { name: 'Настройки cookie', exact: true, includeHidden: true })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Политика конфиденциальности', exact: true })).toHaveCount(1);
  }
});

test('Back fallback discards query and fragment when a schedule page is the first entry', async ({ page, context, baseURL }) => {
  const hits = await interceptHit(context);
  const entry = new URL('/raspisanie/?utm_source=fixture#test', baseURL!).href;
  await Promise.all([page.waitForURL(entry), page.evaluate(url => location.replace(url), entry)]);
  expect(await page.evaluate(() => history.length)).toBe(1);
  await page.getByRole('link', { name: /вернуться назад/i }).click();
  await expect(page).toHaveURL(new URL('/', baseURL!).href);
  expect(hits).toHaveLength(0);
});

test('hiding the tab before the frame starts allows a single retry on return', async ({ page, context }) => {
  const hits = await interceptHit(context);
  const setVisibility = (state: DocumentVisibilityState) => page.evaluate(visibilityState => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibilityState });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await fixture(page);
  const held = await holdNextFrame(page);
  await agree(page).click();
  await held.ready;
  await setVisibility('hidden');
  await expect(frame(page)).toHaveCount(0);
  expect(hits).toHaveLength(0);
  held.release();
  await setVisibility('visible');
  await expect.poll(() => hits.length).toBe(1);
  await expect(frame(page)).toHaveCount(0);
  await setVisibility('hidden');
  await setVisibility('visible');
  await expect(frame(page)).toHaveCount(0);
  expect(hits).toHaveLength(1);
});
