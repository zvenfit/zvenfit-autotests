import type { BrowserContext, Request } from '@playwright/test';

export const framePath = '/js/cookie-analytics-frame.html';
const sdk = 'https://mc.yandex.ru/metrika/tag.js';

export async function interceptMetrika(context: BrowserContext) {
  const calls: Request[] = [];
  const commands: string[] = [];
  let fail = false;
  let load: Promise<void> | undefined;
  await context.exposeBinding('recordMetrikaCommand', (_source, command: string) => { commands.push(command); });
  await context.route('https://mc.yandex.ru/**', async route => {
    const request = route.request();
    calls.push(request);
    if (request.url() !== sdk) return route.fulfill({ status: 204 });
    if (fail) return route.abort('failed');
    await load;
    return route.fulfill({
      contentType: 'text/javascript',
      body: `(() => {
        const queued = window.ym.a || [];
        window.ym = (id, command, value, options) => {
          window.recordMetrikaCommand(command);
          if (command === 'init' && value.defer === true) return;
          if (command !== 'hit') throw Error('Unexpected SDK call');
          fetch('https://mc.yandex.ru/watch/' + id, {
            method: 'POST', mode: 'no-cors', credentials: 'omit',
            body: JSON.stringify({ url: value, referrer: options.referer })
          }).then(options.callback);
        };
        queued.forEach(args => window.ym(...args));
      })();`,
    });
  });
  return {
    calls,
    commands,
    failLoad: () => { fail = true; },
    restoreLoad: () => { fail = false; },
    holdLoad() {
      let release = () => {};
      load = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
  };
}
