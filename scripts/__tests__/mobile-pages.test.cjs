const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const measure = path.resolve(__dirname, '../measure-mobile-pages.cjs');
const compare = path.resolve(__dirname, '../compare-mobile-pages.cjs');

async function directory(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'mobile-metrics-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('direct CSS is measured; CSS 302 → 200 makes the series unusable', async t => {
  const root = await directory(t);
  await mkdir(path.join(root, 'dist'));
  await Promise.all(['index.html', '404.html'].map(name => writeFile(path.join(root, 'dist', name), '')));
  await writeFile(path.join(root, 'dist/sitemap.xml'), '<urlset><url><loc>https://zvenfit.ru/</loc></url></urlset>');
  const sha = 'a'.repeat(40);
  let redirect = false;
  let stylesheetHits = 0;
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'x-amz-meta-deployed-sha': sha });
      res.end('<link rel="stylesheet" href="/first.css"><h1>Mobile page fixture</h1>');
    } else if (req.url === '/first.css' && redirect) {
      res.writeHead(302, { Location: '/final.css' }).end();
    } else if (req.url === '/first.css' || req.url === '/final.css') {
      stylesheetHits++;
      res.writeHead(200, { 'Content-Type': 'text/css' }).end('h1 { color: green }');
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {
    ...process.env, ZVENFIT_FRONTEND_PATH: root,
    PLAYWRIGHT_BASE_URL: 'http://127.0.0.1:' + server.address().port, EXPECTED_DEPLOYED_SHA: sha,
  };
  const run = () => exec(process.execPath, [measure, '/'], { env });
  const direct = (await run()).stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(direct.length, 3);
  assert.equal(stylesheetHits, 3);
  for (const row of direct) {
    assert.ok(row.bytesByType.Stylesheet > 0);
    assert.equal(row.frontendCommit, sha);
    assert.match(row.profileDigest, /^[a-f0-9]{64}$/);
  }
  redirect = true;
  await assert.rejects(run, error => {
    assert.equal(error.code, 1);
    const rows = error.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.run), [1, 2, 3]);
    for (const row of rows) {
      assert.ok(row.failures.some(([url, reason]) => url.endsWith('/first.css') && reason.includes('302')));
      assert.ok(error.stderr.includes('/ run ' + row.run + ': /first.css'));
    }
    return true;
  });
});

test('production measurement requires its SHA before opening a browser', async () => {
  const env = { ...process.env, PLAYWRIGHT_BASE_URL: 'https://zvenfit.ru', ZVENFIT_FRONTEND_PATH: '/unused' };
  delete env.EXPECTED_DEPLOYED_SHA;
  await assert.rejects(exec(process.execPath, [measure], { env }), /Set EXPECTED_DEPLOYED_SHA/);
});

test('comparison validates raw bytes, profile and release identity', async t => {
  const root = await directory(t);
  const input = path.join(root, 'runs.jsonl');
  const before = path.join(root, 'before.json');
  const after = path.join(root, 'after.json');
  const row = {
    origin: 'https://zvenfit.ru', browser: 'fixture', route: '/', profileDigest: 'a'.repeat(64),
    frontendCommit: 'c'.repeat(40), status: 200, failures: [], pending: 0,
    bytes: 42, requests: 2, sameOrigin: 2, bytesByType: { Document: 32, Image: 10 },
    ttfbMs: 1, fcpMs: 2, lcpMs: 3, loadMs: 4, cls: 0,
  };
  async function summarize(changed = {}) {
    const rows = [1, 2, 3].map(run => ({ ...row, ...(run === 2 ? changed : {}), run }));
    await writeFile(input, rows.map(sample => JSON.stringify(sample)).join('\n'));
    return JSON.parse((await exec(process.execPath, [compare, '--medians', input])).stdout);
  }
  const medians = await summarize();
  assert.equal(medians.frontendCommit, row.frontendCommit);
  assert.equal(medians.profileDigest, row.profileDigest);
  assert.equal(medians.pages[0].imageBytes, 10);
  for (const bytesByType of [[], null, {}, { Image: 40 }, { Document: 44, Image: -2 }, { Document: '42' }]) {
    await assert.rejects(summarize({ bytesByType }), /Invalid bytesByType/);
  }
  await assert.rejects(summarize({ frontendCommit: 'd'.repeat(40) }), /Mixed measurement/);
  await assert.rejects(summarize({ profileDigest: 'b'.repeat(64) }), /Mixed measurement/);
  await writeFile(before, JSON.stringify(medians));
  const pair = async props => {
    await writeFile(after, JSON.stringify({ ...medians, ...props }));
    return exec(process.execPath, [compare, before, after]);
  };
  await assert.rejects(pair({ profileDigest: 'b'.repeat(64) }), /incompatible measurement profiles/);
  await assert.rejects(pair({ profileDigest: undefined }), /incompatible measurement profiles/);
  await assert.rejects(pair({ frontendCommit: undefined }), /Missing production frontend commit/);
  assert.match((await pair({ frontendCommit: 'd'.repeat(40) })).stdout, /0,00 \/ 0,0%/);
});
