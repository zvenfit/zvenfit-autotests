import { expect, type Locator, type Page } from '@playwright/test';

export class ApplicationPage {
  readonly name: Locator;
  readonly phone: Locator;
  readonly contactMethod: Locator;
  readonly telegramUsername: Locator;
  readonly personalDataConsent: Locator;
  readonly advertisingConsent: Locator;
  readonly submit: Locator;
  readonly submitting: Locator;
  readonly success: Locator;
  readonly error: Locator;

  constructor(private readonly page: Page) {
    this.name = page.getByLabel('Имя');
    this.phone = page.getByLabel('Номер');
    this.contactMethod = page.getByLabel('Как с вами связаться?');
    this.telegramUsername = page.getByLabel('Ваш username в Telegram');
    this.personalDataConsent = page.getByRole('checkbox', { name: /согласие на обработку персональных данных/ });
    this.advertisingConsent = page.getByRole('checkbox', { name: /рекламные рассылки/ });
    this.submit = page.getByRole('button', { name: 'Отправить' });
    this.submitting = page.getByRole('button', { name: 'Отправляем...' });
    this.success = page.locator('#tg-send .success-message');
    this.error = page.locator('#tg-send .error-message');
  }

  async open(query = ''): Promise<void> {
    await this.page.goto(`/forma-dlya-zayavki/${query}`, { waitUntil: 'domcontentloaded' });
    await expect(this.page).toHaveTitle(/Запись в ZvenFit/);
    await expect(this.name).toBeVisible();
  }

  async clickDisabledDocument(name: string, hasTouch: boolean): Promise<void> {
    const link = this.page.getByRole('link', { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toBeDisabled();
    await expect(link).not.toHaveAttribute('href');

    // A disabled link needs a real pointer. Hit the first line even when the text wraps.
    await link.scrollIntoViewIfNeeded();
    const target = await link.evaluateHandle(element => {
      const { left, top, width, height } = element.getClientRects()[0];
      const point = { x: left + width / 2, y: top + height / 2, hit: false };
      element.addEventListener('click', event => { point.hit = event.isTrusted; }, { once: true });
      return point;
    });
    const { x, y } = await target.jsonValue();
    if (hasTouch) await this.page.touchscreen.tap(x, y);
    else await this.page.mouse.click(x, y);
    const { hit } = await target.jsonValue();
    await target.dispose();
    expect(hit, name).toBe(true);
  }

  async expectConsentsReset(): Promise<void> {
    // The confirmation hides the form. Inspect both controls immediately.
    for (const id of ['lead-data-consent', 'lead-advertising-consent']) {
      expect(await this.page.locator('#' + id).isChecked(), id).toBe(false);
    }
  }

  async expectReadableError(message: string): Promise<void> {
    const text = this.error.getByText(message);
    await expect(text).toBeVisible();
    await expect(text).toBeInViewport({ ratio: 1 });
    // The sticky notice can obscure an element that still intersects the viewport.
    await expect.poll(() => text.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return [0.1, 0.5, 0.9].every(fraction =>
        element.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height * fraction)),
      );
    })).toBe(true);
  }

  async waitForWebflowRuntime(): Promise<void> {
    await expect
      .poll(() =>
        this.page.evaluate(
          () => typeof (window as Window & { Webflow?: { require?: unknown } }).Webflow?.require,
        ),
      )
      .toBe('function');
  }

  async fill(values: {
    name?: string;
    phone?: string;
    contactMethod?: 'Позвонить' | 'WhatsApp' | 'Макс' | 'Telegram';
    telegramUsername?: string;
  } = {}): Promise<void> {
    await this.name.fill(values.name ?? 'Тестовый посетитель');
    await this.phone.fill(values.phone ?? '+7 (999) 000-00-00');
    await this.contactMethod.selectOption(values.contactMethod ?? 'Позвонить');

    if (values.contactMethod === 'Telegram' && values.telegramUsername) {
      await this.telegramUsername.fill(values.telegramUsername);
    }
  }
}
