import { expect, test } from '@playwright/test';
import { ApplicationPage } from '../../pages/application.page';
import { fulfillJson, installLeadRuntimeConfig } from '../support/api-stubs';
import { blockNonEssentialResources } from '../support/network';

test.use({ viewport: { width: 390, height: 844 } });

for (const status of [429, 500]) {
  test(`Плашка не перекрывает ошибку ${status} и повторную отправку после потери фокуса`, async ({
    page, baseURL, isMobile,
  }) => {
    await blockNonEssentialResources(page, baseURL!, {
      allowExternalDocuments: false,
      allowLayoutResources: true,
      allowRuntimeResources: true,
    });
    await installLeadRuntimeConfig(page);
    const api = 'https://api.local.test/lead';
    await page.route(api, route => fulfillJson(route, 200, { ok: true }));
    await page.route(api, route => fulfillJson(route, status, { ok: false }), { times: 1 });
    const form = new ApplicationPage(page);
    const notice = page.getByRole('complementary', { name: 'Уведомление о cookie' });
    await form.open();
    await page.evaluate(async () => { await document.fonts.ready; });
    await expect(notice).toBeInViewport();
    await form.fill();
    await form.submit.click();
    await expect(form.error).toBeFocused();
    await expect(form.error).toContainText(status === 429 ? 'Слишком много попыток' : 'Не удалось отправить');

    // Use the page margin so a locator click cannot scroll the form into view.
    const tapOutside = () => isMobile ? page.touchscreen.tap(8, 160) : page.mouse.click(8, 160);
    const scrollY = await page.evaluate(() => window.scrollY);
    await tapOutside();
    await expect(form.error).not.toBeFocused();
    await expect(form.submit).toBeEnabled();
    await expect(notice).toBeVisible();
    const banner = await notice.boundingBox();
    for (const target of [form.error, form.submit]) {
      await expect(target).toBeInViewport({ ratio: 1 });
      const box = await target.boundingBox();
      expect(box!.y + box!.height).toBeLessThanOrEqual(banner!.y);
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);

    await form.submit.click();
    await expect(form.success).toBeVisible();
    await tapOutside();
    await expect(notice).toBeInViewport({ ratio: 1 });
  });
}
