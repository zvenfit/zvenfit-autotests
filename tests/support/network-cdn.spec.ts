import { expect, test } from '@playwright/test';

import { createResourceFilter } from './network';

const bucket = 'https://storage.yandexcloud.net/zvenfit/v2';
const bunnyCss = 'https://fonts.bunny.net/css?family=Roboto:400&display=swap';
const robotoFont = 'https://cdn.jsdelivr.net/fontsource/fonts/roboto@latest/cyrillic-400-normal.woff2';

for (const allowRuntimeResources of [false, true]) {
  for (const allowLayoutResources of [false, true]) {
    test(`CDN asset requests: runtime=${allowRuntimeResources}, layout=${allowLayoutResources}`, () => {
      const isAllowed = createResourceFilter('https://zvenfit.ru', { allowRuntimeResources, allowLayoutResources });
      const cases = [
        [`${bucket}/js/jquery-3.5.1.min.js`, 'script', allowRuntimeResources],
        [`${bucket}/js/webflow.js?v=2`, 'script', allowRuntimeResources],
        [`${bucket}/css/normalize.min.css`, 'stylesheet', allowLayoutResources],
        [`${bucket}/css/webflow.min.css`, 'stylesheet', allowLayoutResources],
        [`${bucket}/fonts/roadrage.ttf`, 'font', allowLayoutResources],
        [bunnyCss, 'stylesheet', allowLayoutResources],
        [robotoFont, 'font', allowLayoutResources],
        [`${bucket}/js/webflow.js?v=2`, 'fetch', false],
        [bunnyCss, 'script', false],
        ['https://cdn.jsdelivr.net/npm/example/font.woff2', 'font', false],
      ] as const;

      for (const [url, type, expected] of cases) {
        expect.soft(isAllowed(url, type), `${type} ${url}`).toBe(expected);
      }
    });
  }
}
