import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname } from 'node:path';

import { blockNonEssentialResources } from './network';

const contentTypes: Record<string, string> = {
  '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};

// Serve successful responses even for the filenames that only release B will emit.
const server = createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://localhost');
  res.setHeader('Content-Type', contentTypes[extname(pathname)] ?? 'text/html');
  res.end();
});

test.beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

test.afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

for (const allowRuntimeResources of [false, true]) {
  for (const allowLayoutResources of [false, true]) {
    test(`Astro asset requests: runtime=${allowRuntimeResources}, layout=${allowLayoutResources}`, async ({ page }) => {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await blockNonEssentialResources(page, origin, { allowRuntimeResources, allowLayoutResources });
      await page.goto(origin);

      const cases = [
        ['/_astro/jquery-3.5.1.min.B7q_K-9d.js?v=1', 'script', allowRuntimeResources],
        ['/_astro/webflow.B7q_K-9d.js', 'script', allowRuntimeResources],
        ['/_astro/normalize.min.B7q_K-9d.css', 'style', allowLayoutResources],
        ['/_astro/webflow.min.B7q_K-9d.css?v=1', 'style', allowLayoutResources],
        ['/_astro/roadrage.B7q_K-9d.ttf', 'font', allowLayoutResources],
        ['/_astro/roboto-condensed-cyrillic-400-normal.B7q_K-9d.woff2', 'font', allowLayoutResources],
        ['/_astro/zvenfit.webflow.min.css', 'style', true],
        ['/_astro/zvenfit.webflow.min.B7q_K-9d.css', 'style', true],
        ['/_astro/zvenfit.webflow.BEuBeP5u.css', 'style', true],
        ['/_astro/schedule.BO7FJ-8J.js', 'script', true],
        ['/other/webflow.B7q_K-9d.js', 'script', true],
        ['/_astro/webflow.B7q_K-9d.js?wrong-type', 'fetch', false],
      ] as const;

      for (const [path, as, expected] of cases) {
        const loaded = await page.evaluate(({ path, as }) => new Promise<boolean>(resolve => {
          const link = document.createElement('link');
          link.rel = 'preload';
          link.as = as;
          link.href = path;
          link.crossOrigin = 'anonymous';
          link.onload = () => resolve(true);
          link.onerror = () => resolve(false);
          document.head.append(link);
        }), { path, as });
        expect.soft(loaded, `${as} ${path}`).toBe(expected);
      }
    });
  }
}
