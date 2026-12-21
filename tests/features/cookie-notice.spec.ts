import { expect, test, type Page } from '@playwright/test';
import { ApplicationPage } from '../../pages/application.page';
import { fulfillJson, installLeadRuntimeConfig, type LeadPayload } from '../support/api-stubs';
import { blockNonEssentialResources } from '../support/network';

const notice = (page: Page) => page.getByRole('complementary', { name: 'Уведомление о cookie' });
const dismiss = (page: Page) => notice(page).getByRole('button', { name: 'Понятно', exact: true });

test.beforeEach(async ({ page, baseURL }) => {
  await blockNonEssentialResources(page, baseURL!, { allowExternalDocuments: false });
});

for (const width of [320, 390, 1440]) {
  test(`Уведомление при ширине ${width} px закрывается и не запрашивает согласие`, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/');
    await expect(notice(page)).toBeInViewport({ ratio: 1 });
    await expect(notice(page).getByRole('button')).toHaveCount(1);
    const placeholder = notice(page).getByRole('link', { name: 'cookie и похожие технологии' });
    await expect(placeholder).toBeDisabled();
    expect(await placeholder.getAttribute('href')).toBeNull();
    await dismiss(page).focus();
    await page.keyboard.press('Enter');
    await expect(notice(page)).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('zvenfit_cookie_consent'))).toBeNull();
    await page.reload();
    await expect(notice(page)).toBeHidden();
    await page.goto('/forma-dlya-zayavki/');
    await expect(notice(page)).toBeHidden();
  });
}

const campaign = {
  utm_source: 'notice', utm_medium: 'local', utm_campaign: 'spring', gclid: 'test-click',
};

async function attribution(page: Page) {
  return page.evaluate(() => {
    const cookie = document.cookie.split('; ').find(value => value.startsWith('zvenfit_attr='));
    return {
      local: localStorage.getItem('zvenfit_attribution'),
      session: sessionStorage.getItem('zvenfit_attribution'),
      cookie: cookie ? decodeURIComponent(cookie.slice('zvenfit_attr='.length)) : null,
    };
  });
}

async function interceptLeads(page: Page) {
  const leads: LeadPayload[] = [];
  await installLeadRuntimeConfig(page);
  await page.route('https://api.local.test/lead', route => {
    expect(route.request().method()).toBe('POST');
    leads.push(route.request().postDataJSON() as LeadPayload);
    return fulfillJson(route, 200, { ok: true, lead_id: 'local-only' });
  });
  return leads;
}

async function submitLead(page: Page, form: ApplicationPage) {
  await form.fill();
  // DEV-49 can ship independently from the notice.
  const consent = page.getByRole('checkbox', { name: /согласие на обработку персональных данных/ });
  if (await consent.count()) await consent.check();
  await form.submit.click();
  await expect(form.success).toBeVisible();
}

test('Закрытие сохраняет рекламные метки и не дублирует технический просмотр', async ({ page }) => {
  const views: string[] = [];
  const leads = await interceptLeads(page);
  await page.route('**/js/traffic-config.js*', route => route.fulfill({
    contentType: 'text/javascript',
    body: "window.ZVENFIT_TRAFFIC_API = '/api/traffic';",
  }));
  await page.route('**/api/traffic', route => {
    expect(route.request().method()).toBe('POST');
    views.push(route.request().postDataJSON().url);
    return route.fulfill({ status: 204 });
  });

  await page.goto('/?' + new URLSearchParams(campaign));
  const landing = page.url();
  await expect.poll(() => views).toEqual([landing]);
  const before = await attribution(page);
  for (const record of Object.values(before)) {
    expect(JSON.parse(record ?? 'null')).toMatchObject({ params: campaign });
  }
  await dismiss(page).click();
  await expect(notice(page)).toBeHidden();
  expect(await attribution(page)).toEqual(before);

  // Keeping query parameters on the form would let submit recreate a lost campaign.
  const form = new ApplicationPage(page);
  await form.open();
  expect(new URL(page.url()).search).toBe('');
  await expect(notice(page)).toBeHidden();
  await expect.poll(() => views).toEqual([landing, page.url()]);
  await submitLead(page, form);
  expect(leads).toHaveLength(1);
  expect(leads[0].utm).toEqual(campaign);
  expect(views).toEqual([landing, page.url()]);
});

test('Ошибка сохранения закрытия плашки не мешает отправить заявку с метками', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const leads = await interceptLeads(page);
  await page.addInitScript(() => {
    // Fail only the notice's reads and writes. Attribution uses its own keys.
    const { getItem, setItem } = Storage.prototype;
    const checkAccess = (key: string) => {
      if (key === 'zvenfit_cookie_notice_v1') throw new DOMException('Blocked', 'SecurityError');
    };
    Storage.prototype.getItem = function (key) {
      checkAccess(key);
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      checkAccess(key);
      setItem.call(this, key, value);
    };
  });
  await page.goto('/?' + new URLSearchParams(campaign));
  expect(errors).toEqual([]);
  await dismiss(page).click();
  await expect(notice(page)).toBeHidden();

  const form = new ApplicationPage(page);
  await form.open();
  await expect(dismiss(page)).toBeVisible();
  await dismiss(page).click();
  await submitLead(page, form);
  expect(leads).toHaveLength(1);
  expect(leads[0].utm).toEqual(campaign);
  expect(errors).toEqual([]);
});
