// Inputs are cold navigation samples (.jsonl) or a saved median series (.json).
const { readFileSync } = require('node:fs');
const { compatibleProfiles, isProductionOrigin } = require('./mobile-page-profile.cjs');

const sampleKeys = ['bytes', 'requests', 'sameOrigin', 'ttfbMs', 'fcpMs', 'lcpMs', 'loadMs', 'cls'];
const metricKeys = [...sampleKeys, 'imageBytes', 'styleScriptFontBytes'];
const finiteMetric = value => Number.isFinite(value) && value >= 0;
// Network.ResourceType in the pinned Chromium protocol.
const resourceTypes = new Set([
  'Document', 'Stylesheet', 'Image', 'Media', 'Font', 'Script', 'TextTrack', 'XHR', 'Fetch',
  'Prefetch', 'EventSource', 'WebSocket', 'Manifest', 'SignedExchange', 'Ping',
  'CSPViolationReport', 'Preflight', 'FedCM', 'Other',
]);
const validBytes = value => Number.isSafeInteger(value) && value >= 0;

function groupMedian(samples, get) {
  const values = samples.map(get).sort((a, b) => a - b);
  if (!values.every(finiteMetric)) throw new Error('Missing metric for ' + samples[0].route);
  return values[1];
}

function validByteBreakdown(row) {
  const breakdown = row.bytesByType;
  if (!breakdown || typeof breakdown !== 'object' || Array.isArray(breakdown)) return false;
  if (!Object.hasOwn(breakdown, 'Document') || !Object.keys(breakdown).every(type => resourceTypes.has(type))) return false;
  const counts = Object.values(breakdown);
  return validBytes(row.bytes) && row.bytes > 0 && counts.every(validBytes) &&
    counts.reduce((total, n) => total + n, 0) === row.bytes;
}

function summarize(rows) {
  if (!rows.length) throw new Error('Empty sample series');
  const { browser, origin, profileDigest, frontendCommit } = rows[0];
  const groups = new Map();
  for (const row of rows) {
    const okStatus = row.status === 200 || (row.route === '/404.html' && row.status === 404);
    if (!validByteBreakdown(row)) throw new Error('Invalid bytesByType for ' + row.route);
    if (row.profileDigest !== profileDigest || row.frontendCommit !== frontendCommit) {
      throw new Error('Mixed measurement profile or frontend commit for ' + row.route);
    }
    if (row.browser !== browser || row.origin !== origin || row.error || row.pending !== 0 ||
        row.failures?.length !== 0 || !okStatus) {
      throw new Error('Incomplete or mixed sample for ' + row.route);
    }
    if (!groups.has(row.route)) groups.set(row.route, []);
    groups.get(row.route).push(row);
  }
  const pages = [];
  for (const [route, samples] of groups) {
    if (samples.map(s => s.run).sort().join(',') !== '1,2,3') {
      throw new Error('Expected three cold runs for ' + route);
    }
    const page = { route };
    for (const key of sampleKeys) page[key] = groupMedian(samples, s => s[key]);
    page.imageBytes = groupMedian(samples, s => s.bytesByType.Image ?? 0);
    page.styleScriptFontBytes = groupMedian(samples, s =>
      (s.bytesByType.Stylesheet ?? 0) + (s.bytesByType.Script ?? 0) + (s.bytesByType.Font ?? 0));
    pages.push(page);
  }
  return { schemaVersion: 1, origin, browser, profileDigest, frontendCommit, runsPerPage: 3, pages };
}

function readSeries(file) {
  const text = readFileSync(file, 'utf8').trim();
  const data = file.endsWith('.json') ? JSON.parse(text) : summarize(text.split('\n').map(line => JSON.parse(line)));
  if (data.schemaVersion !== 1 || data.runsPerPage !== 3 || !data.browser || !data.origin ||
      !Array.isArray(data.pages) || !data.pages.length) throw new Error('Invalid median series: ' + file);
  if (data.profileDigest !== undefined && (typeof data.profileDigest !== 'string' || !/^[0-9a-f]{64}$/.test(data.profileDigest))) {
    throw new Error('Invalid profileDigest in ' + file);
  }
  if (data.frontendCommit != null && (typeof data.frontendCommit !== 'string' || !/^[0-9a-f]{40}$/.test(data.frontendCommit))) {
    throw new Error('Invalid frontend commit in ' + file);
  }
  if (data.profileDigest && isProductionOrigin(data.origin) && !data.frontendCommit) {
    throw new Error('Missing production frontend commit in ' + file);
  }
  const routes = new Set();
  for (const page of data.pages) {
    if (typeof page.route !== 'string' || !page.route.startsWith('/') || routes.has(page.route) ||
        !metricKeys.every(key => finiteMetric(page[key])) || !validBytes(page.bytes) || page.bytes === 0 ||
        ![page.imageBytes, page.styleScriptFontBytes].every(n => validBytes(n) && n <= page.bytes)) {
      throw new Error('Invalid or duplicate page in ' + file);
    }
    routes.add(page.route);
  }
  return data;
}

const [first, second, ...extra] = process.argv.slice(2);
if (!first || extra.length || (first === '--medians' && !second)) {
  throw new Error('Usage: compare-mobile-pages.cjs --medians runs.jsonl | before.{jsonl,json} [after.{jsonl,json}]');
}
if (first === '--medians') {
  console.log(JSON.stringify(readSeries(second), null, 2));
} else {
  const before = readSeries(first);
  const after = second ? readSeries(second) : null;
  if (after && (before.browser !== after.browser || before.origin !== after.origin)) {
    throw new Error('The two series must use the same origin and browser version');
  }
  if (after && !compatibleProfiles(before.profileDigest, after.profileDigest)) {
    throw new Error('Missing or incompatible measurement profiles');
  }
  const beforePages = new Map(before.pages.map(p => [p.route, p]));
  const afterPages = new Map((after?.pages ?? []).map(p => [p.route, p]));
  const decimal = (n, digits) => n.toFixed(digits).replace('.', ',');
  const mb = bytes => decimal(bytes / 1e6, 2);
  const sec = ms => decimal(ms / 1000, 2);
  const volume = ['| URL | Объём, МБ | Изображения, МБ | JS + CSS + шрифты, МБ | Запросы всего (к сайту) | Δ объёма, МБ / % |',
    '|---|---:|---:|---:|---:|---:|'];
  const speed = ['| URL | TTFB, с | FCP, с | LCP, с | Load, с | CLS | Δ LCP / Load, с |',
    '|---|---:|---:|---:|---:|---:|---:|'];
  for (const route of [...new Set([...beforePages.keys(), ...afterPages.keys()])].sort()) {
    const a = beforePages.get(route);
    const b = afterPages.get(route);
    const pair = format => (a ? format(a) : '—') + ' → ' + (b ? format(b) : '—');
    const row = cells => '| `' + route + '` | ' + cells.join(' | ') + ' |';
    volume.push(row([
      pair(s => mb(s.bytes)), pair(s => mb(s.imageBytes)), pair(s => mb(s.styleScriptFontBytes)),
      pair(s => `${s.requests} (${s.sameOrigin})`),
      a && b ? mb(b.bytes - a.bytes) + ' / ' + decimal(100 * (b.bytes - a.bytes) / a.bytes, 1) + '%' : '—',
    ]));
    speed.push(row([
      ...['ttfbMs', 'fcpMs', 'lcpMs', 'loadMs'].map(key => pair(s => sec(s[key]))),
      pair(s => decimal(s.cls, 3)),
      a && b ? sec(b.lcpMs - a.lcpMs) + ' / ' + sec(b.loadMs - a.loadMs) : '—',
    ]));
  }
  console.log(['#### Переданный объём и запросы', '', ...volume, '',
    '#### Скорость загрузки и стабильность вёрстки', '', ...speed].join('\n'));
}
