// One JSON line per cold navigation. Run against the same origin and browser
// version before and after a release. This is separate from the E2E suite.
const { chromium, devices } = require('@playwright/test');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { currentProfileDigest, isProductionOrigin } = require('./mobile-page-profile.cjs');

const origin = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://127.0.0.1:43987').origin;
const expectedSha = process.env.EXPECTED_DEPLOYED_SHA;
const frontend = process.env.ZVENFIT_FRONTEND_PATH ?? path.resolve(__dirname, '../../zvenfit-frontend');
const staticTypes = new Set(['script', 'stylesheet', 'font', 'image', 'media']);
const assetPrefixes = [
  'https://storage.yandexcloud.net/zvenfit/',
  'https://fonts.bunny.net/',
  'https://cdn.jsdelivr.net/fontsource/fonts/',
];

function routesToMeasure() {
  const sitemap = readFileSync(path.join(frontend, 'dist/sitemap.xml'), 'utf8');
  const routes = [...sitemap.matchAll(/<loc>https:\/\/zvenfit\.ru([^<]*)<\/loc>/g)]
    .map(match => match[1] || '/');
  if (!routes.includes('/')) throw new Error('Expected home page in the built sitemap');
  const all = [...new Set([...routes, '/404.html'])].sort();
  const htmlRoutes = readdirSync(path.join(frontend, 'dist'), { recursive: true })
    .filter(file => file.endsWith('.html'))
    .map(file => '/' + file.split(path.sep).join('/').replace(/(^|\/)index\.html$/, '$1'));
  const missing = htmlRoutes.filter(route => !all.includes(route));
  const unbuilt = all.filter(route => !htmlRoutes.includes(route));
  if (missing.length || unbuilt.length) {
    throw new Error('Route coverage mismatch. Missing from measurement: ' + missing + '. Missing from build: ' + unbuilt);
  }
  const selected = process.argv.slice(2);
  if (selected.some(route => !all.includes(route))) throw new Error('Unknown page');
  return selected.length ? selected : all;
}

async function measure(browser, route) {
  const context = await browser.newContext({
    ...devices['Pixel 7'], locale: 'ru-RU', timezoneId: 'Europe/Moscow', serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    const url = new URL(route, origin).href;
    const failures = [];
    const pending = new Set();
    const eligible = request => request.method() === 'GET' && (
      (request.isNavigationRequest() && request.frame() === page.mainFrame() && request.url() === url) ||
      (staticTypes.has(request.resourceType()) && (new URL(request.url()).origin === origin ||
        assetPrefixes.some(prefix => request.url().startsWith(prefix))))
    );
    await context.route('**/*', handler => {
      const request = handler.request();
      if (!eligible(request)) return handler.abort();
      pending.add(request);
      return handler.continue();
    });
    // CDP loadingFinished describes the final response only. A redirected
    // asset cannot supply a comparable request/byte total for this profile.
    page.on('response', response => {
      const status = response.status();
      if ([301, 302, 303, 307, 308].includes(status)) {
        failures.push([response.url(), 'HTTP redirect ' + status]);
      } else if ([204, 205, 304].includes(status) && staticTypes.has(response.request().resourceType())) {
        failures.push([response.url(), 'HTTP ' + status + ' without a resource body on a cold load']);
      }
    });
    page.on('requestfinished', request => pending.delete(request));
    page.on('requestfailed', request => {
      if (pending.delete(request)) failures.push([request.url(), request.failure()?.errorText]);
    });
    await page.addInitScript(() => {
      window.pageLcp = 0;
      window.pageCls = 0;
      let firstShift = -Infinity;
      let lastShift = -Infinity;
      let shiftSum = 0;
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.pageLcp = entry.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (entry.hadRecentInput) continue;
          if (entry.startTime - lastShift >= 1000 || entry.startTime - firstShift >= 5000) {
            firstShift = entry.startTime;
            shiftSum = 0;
          }
          lastShift = entry.startTime;
          shiftSum += entry.value;
          window.pageCls = Math.max(window.pageCls, shiftSum);
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });

    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 40, downloadThroughput: 5_000_000, uploadThroughput: 1_250_000,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const responses = new Map();
    const totals = { bytes: 0, requests: 0, sameOrigin: 0, bytesByType: {} };
    cdp.on('Network.responseReceived', ({ requestId, response, type }) => {
      if (!/^https?:/.test(response.url)) return;
      responses.set(requestId, { url: response.url, type });
      if (response.status >= 400 && !(response.url === url && route === '/404.html' && response.status === 404)) {
        failures.push([response.url, response.status]);
      }
    });
    cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength }) => {
      const response = responses.get(requestId);
      if (!response) return;
      totals.bytes += encodedDataLength;
      totals.requests++;
      if (new URL(response.url).origin === origin) totals.sameOrigin++;
      totals.bytesByType[response.type] = (totals.bytesByType[response.type] ?? 0) + encodedDataLength;
    });
    const navigation = await page.goto(url, { waitUntil: 'networkidle', timeout: 60_000 });
    if (!navigation || navigation.url() !== url) throw new Error('Unexpected document for ' + route);
    const timings = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const nav = performance.getEntriesByType('navigation')[0];
      return {
        ttfbMs: Math.round(nav.responseStart),
        fcpMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
        lcpMs: Math.round(window.pageLcp),
        loadMs: Math.round(nav.loadEventEnd),
        cls: window.pageCls,
      };
    });
    if (!timings.fcpMs || !timings.lcpMs || !timings.loadMs || !totals.bytes) {
      throw new Error('Missing timing or transfer data for ' + route);
    }
    const frontendCommit = await navigation.headerValue('x-amz-meta-deployed-sha');
    if (expectedSha && frontendCommit !== expectedSha) {
      throw new Error('Unexpected deployed SHA for ' + route);
    }
    const status = navigation.status();
    if (status !== 200 && !(route === '/404.html' && status === 404)) {
      throw new Error('Unexpected document status ' + status);
    }
    return { ...totals, ...timings, frontendCommit, status, failures, pending: pending.size };
  } finally {
    await context.close();
  }
}

async function main() {
  if ((isProductionOrigin(origin) || expectedSha !== undefined) && !/^[0-9a-f]{40}$/.test(expectedSha ?? '')) {
    throw new Error('Set EXPECTED_DEPLOYED_SHA to the full frontend commit for this run');
  }
  const profileDigest = currentProfileDigest();
  const routes = routesToMeasure();
  const browser = await chromium.launch();
  try {
    for (let run = 1; run <= 3; run++) {
      for (const route of routes) {
        const sample = { at: new Date().toISOString(), origin, browser: browser.version(), profileDigest, route, run };
        try {
          const result = await measure(browser, route);
          console.log(JSON.stringify({ ...sample, ...result }));
          if (result.failures.length || result.pending) {
            for (const [resource, reason] of result.failures) {
              console.error(`${route} run ${run}: ${new URL(resource).pathname} — ${reason}`);
            }
            if (result.pending) console.error(`${route} run ${run}: ${result.pending} unfinished request(s)`);
            process.exitCode = 1;
          }
        } catch (error) {
          console.error(`${route} run ${run}: ${error.message}`);
          console.log(JSON.stringify({ ...sample, error: error.message }));
          process.exitCode = 1;
        }
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
