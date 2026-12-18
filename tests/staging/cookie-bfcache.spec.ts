import { expect, test } from '@playwright/test';

const key = 'zvenfit_cookie_consent';
const framePath = '/js/cookie-analytics-frame.html';

for (const withdraw of [false, true]) {
  test(`restored_document_does_not_replay ${withdraw ? 'after a withdrawal in another tab' : 'after back and forward'}`, async ({ page, context }) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Page.enable');
    let notRestored: unknown;
    cdp.on('Page.backForwardCacheNotUsed', event => { notRestored = event.notRestoredExplanations; });
    await page.addInitScript(key => {
      if (window !== window.top) return;
      const documentId = crypto.randomUUID();
      let reads = 0;
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function(name) {
        if (this === localStorage && name === key) reads++;
        return getItem.call(this, name);
      };
      window.addEventListener('pageshow', event => {
        const element = document.documentElement;
        element.dataset.cookieTestDocument = documentId;
        element.dataset.cookieTestPersisted = String(event.persisted);
        element.dataset.cookieTestReads = String(reads);
      });
      window.addEventListener('pagehide', () => {
        document.documentElement.dataset.cookieTestPersisted = 'false';
      });
      window.addEventListener('cookie-test-record-reads', () => {
        document.documentElement.dataset.cookieTestReads = String(reads);
      });
    }, key);
    const hits: string[] = [];
    const views: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      const path = new URL(request.url()).pathname;
      if (path === framePath) hits.push(request.url());
      if (path === '/api/traffic') views.push(new URL(request.postDataJSON().url).pathname);
    });
    const other = withdraw ? await context.newPage() : null;
    await other?.goto('/');
    await page.bringToFront();
    await page.goto('/');
    const root = page.locator('html');
    const frame = page.locator(`iframe[src="${framePath}"]`);
    await expect(root).toHaveAttribute('data-cookie-test-persisted', 'false');
    const documentId = (await root.getAttribute('data-cookie-test-document'))!;
    await page.getByRole('button', { name: 'Согласен', exact: true }).click();
    await expect.poll(() => hits.length).toBe(1);
    await expect(frame).toHaveCount(0);
    await page.goto('/privacy/');
    await expect.poll(() => hits.length).toBe(2);
    await expect(frame).toHaveCount(0);
    await expect(root).toHaveAttribute('data-cookie-test-persisted', 'false');
    const privacyId = await root.getAttribute('data-cookie-test-document');

    if (other) {
      await other.getByRole('button', { name: 'Не согласен', exact: true, includeHidden: true }).evaluate(button => (button as HTMLButtonElement).click());
      await expect.poll(() => other.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    }
    await page.bringToFront();
    await page.goBack({ waitUntil: 'commit' });
    await expect(root, 'Chromium must restore the original BFCache document').toHaveAttribute('data-cookie-test-persisted', 'true').catch(error => {
      throw new Error(`BFCache restore failed. CDP: ${JSON.stringify(notRestored)}`, { cause: error });
    });
    await expect(root).toHaveAttribute('data-cookie-test-document', documentId);
    const readsAtRestore = Number(await root.getAttribute('data-cookie-test-reads'));
    await expect.poll(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('cookie-test-record-reads')));
      return Number(await root.getAttribute('data-cookie-test-reads'));
    }).toBeGreaterThan(readsAtRestore);
    await expect(frame).toHaveCount(0);
    expect(hits).toHaveLength(2);
    expect(views).toEqual(['/', '/privacy/']);

    if (withdraw) {
      await page.reload();
      await expect(page.getByRole('region', { name: 'Настройки cookie' })).toBeVisible();
    } else {
      await page.goForward({ waitUntil: 'commit' });
      await expect(root).toHaveAttribute('data-cookie-test-persisted', 'true');
      await expect(root).toHaveAttribute('data-cookie-test-document', privacyId!);
      await page.evaluate(key => {
        const channel = new BroadcastChannel(key);
        channel.postMessage('failed-deny');
        channel.close();
      }, key);
      await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), key)).toBe('deny');
    }
    expect(hits).toHaveLength(2);
    expect(views).toEqual(withdraw ? ['/', '/privacy/', '/'] : ['/', '/privacy/']);
  });
}

test('Back from the policy restores the form and hides the prompt after consent', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    window.addEventListener('pageshow', event => {
      document.documentElement.dataset.cookieTestPersisted = String(event.persisted);
    });
  });
  const hits: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === framePath && request.method() === 'POST') hits.push(request.url());
  });
  await page.goto('/forma-dlya-zayavki/');
  const name = page.getByLabel('Имя', { exact: true });
  await name.fill('Тестовое имя');
  const prompt = page.getByRole('region', { name: 'Настройки cookie', includeHidden: true });
  await prompt.getByRole('link', { name: 'cookie и похожие технологии' }).click();
  await expect(page).toHaveURL(/\/privacy\/#cookies$/);
  await page.getByRole('button', { name: 'Согласен', exact: true }).click();
  await expect.poll(() => hits.length).toBe(1);
  await expect(page.locator(`iframe[src="${framePath}"]`)).toHaveCount(0);
  await page.goBack({ waitUntil: 'commit' });
  await expect(page.locator('html')).toHaveAttribute('data-cookie-test-persisted', 'true');
  await expect(name).toHaveValue('Тестовое имя');
  await expect(prompt).toBeHidden();
  expect(hits).toHaveLength(1);
});
