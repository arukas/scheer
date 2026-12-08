// Run against one or more built MV3 extension directories using an isolated browser profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import type { CreateProductPayload } from '../src/shared/schema';

const received: CreateProductPayload[] = [];
const backend = createServer(async (req, res) => {
  if (req.headers.origin?.startsWith('chrome-extension://')) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204).end();
    return;
  }
  if (req.method !== 'POST' || req.url !== '/scheer/products') {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  received.push(JSON.parse(Buffer.concat(chunks).toString()));
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ product_id: 'fixture', log_id: 'fixture' }));
});

async function measure(dir: string, base: string) {
  const extension = resolve(dir);
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROME_BIN,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--no-proxy-server',
    ],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const options = await context.newPage();
    await options.goto(new URL('options.html', worker.url()).href);
    await options.evaluate(
      (base) =>
        chrome.storage.local.set({
          config: { server: { base, secret: 'fixture-only' }, storage: { max_history_items: 1 } },
        }),
      base
    );
    const page = await context.newPage();
    await context.route('https://**/*', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('.json'))
        return route.fulfill({
          json: { product: { id: 1, title: 'Fixture', variants: [{ id: 2, price: '19.99' }] } },
        });
      if (path.endsWith('.js'))
        return route.fulfill({ contentType: 'application/javascript', body: '' });
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><script src="/cdn/shop/theme.js"></script><main></main>',
      });
    });
    for (const host of ['demo.myshopify.com', 'store.example']) {
      const url = 'https://' + host + '/products/test';
      await page.goto(url);
      await page.bringToFront();
      for (const [cards, mutate] of [
        [50, false],
        [5000, false],
        [5000, true],
      ] as const) {
        await page.locator('main').evaluate((el, n) => {
          el.innerHTML =
            '<article><a href="/products/item">Product</a><span>19.99</span></article>'.repeat(n);
        }, cards);
        for (const type of ['GET_PAGE_STATUS', 'CREATE_PRODUCT'] as const) {
          const start = received.length;
          const timings: number[] = [];
          for (let i = 0; i < 34; i++) {
            if (mutate) await page.evaluate(() => document.body.toggleAttribute('data-refresh'));
            const elapsed = await options.evaluate(
              async ({ type, url }) => {
                const before = performance.now();
                const reply = await chrome.runtime.sendMessage({ type });
                const duration = performance.now() - before;
                if (
                  type === 'CREATE_PRODUCT'
                    ? reply?.data?.product_id !== 'fixture'
                    : reply?.platform !== 'shopify' || reply.url !== url || !reply.canExtract
                ) {
                  throw new Error('Unexpected ' + type + ' reply: ' + JSON.stringify(reply));
                }
                return duration;
              },
              { type, url }
            );
            if (i >= 3) timings.push(elapsed);
          }
          timings.sort((a, b) => a - b);
          const payloads = received.slice(start);
          assert.equal(payloads.length, type === 'CREATE_PRODUCT' ? 34 : 0);
          for (const payload of payloads) {
            assert.equal(payload.source_url, url);
            assert.equal(payload.product.variants[0].price, '19.99');
          }
          if (type === 'CREATE_PRODUCT') {
            const history = await options.evaluate(
              async () => (await chrome.storage.local.get('history')).history
            );
            assert.equal(history.length, 1);
            assert.equal(history[0].source_url, url);
            assert.equal(history[0].status, 'success');
          }
          console.log(
            JSON.stringify({
              dir,
              host,
              cards,
              mutate,
              type,
              samples: timings.length,
              median_ms: timings[15],
              p95_ms: timings[29],
            })
          );
        }
      }
    }
  } finally {
    await context.close();
  }
}

await new Promise<void>((done) => backend.listen(0, '127.0.0.1', done));
try {
  const base = 'http://127.0.0.1:' + (backend.address() as AddressInfo).port;
  const dirs = process.argv.slice(2);
  for (const dir of dirs.length ? dirs : ['dist/chrome-mv3']) await measure(dir, base);
} finally {
  backend.close();
}
