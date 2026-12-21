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

test('Закрытие сохраняет рекламные метки и не дублирует технический просмотр', async ({ page }) => {
  const views: string[] = [];
  let payload: LeadPayload | undefined;
  await installLeadRuntimeConfig(page);
  await page.route('**/js/traffic-config.js*', route => route.fulfill({
    contentType: 'text/javascript',
    body: "window.ZVENFIT_TRAFFIC_API = '/api/traffic';",
  }));
  await page.route('**/api/traffic', route => {
    views.push(route.request().postDataJSON().url);
    return route.fulfill({ status: 204 });
  });
  await page.route('https://api.local.test/lead', route => {
    payload = route.request().postDataJSON() as LeadPayload;
    return fulfillJson(route, 200, { ok: true });
  });
  const form = new ApplicationPage(page);
  await form.open('?utm_source=notice&utm_medium=local&utm_campaign=spring&gclid=test-click');
  await expect.poll(() => views).toEqual([page.url()]);
  await dismiss(page).click();
  await form.fill();
  // DEV-49 can ship independently from the notice.
  const consent = page.getByRole('checkbox', { name: /согласие на обработку персональных данных/ });
  if (await consent.count()) await consent.check();
  await form.submit.click();
  await expect(form.success).toBeVisible();
  expect(payload?.utm).toEqual({
    utm_source: 'notice', utm_medium: 'local', utm_campaign: 'spring', gclid: 'test-click',
  });
  expect(views).toEqual([page.url()]);
});

test('Плашка закрывается и при заблокированном хранилище', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
  });
  await page.goto('/');
  await dismiss(page).click();
  await expect(notice(page)).toBeHidden();
  await page.reload();
  await expect(dismiss(page)).toBeVisible();
});
