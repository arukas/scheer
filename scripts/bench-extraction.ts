// node --import tsx scripts/bench-extraction.ts
import { imageIdLookup, normalizeSrc, optionValueLookup } from '../src/shared/extractors/helpers';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fakeBrowser } from 'wxt/testing';

const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (html: string) => { window: { document: Document } };
};
Object.assign(globalThis, { chrome: fakeBrowser, browser: fakeBrowser });
const { extractShopbaseProduct } = await import('../src/shared/extractors/shopbase');
const { extractShadowshopProduct } = await import('../src/shared/extractors/shadowshop');
const { extractAlibaba1688Product } = await import('../src/shared/extractors/alibaba1688');

async function measure(label: string, cases: Record<string, () => unknown>, batch: number) {
  const runs = Object.entries(cases).map(([name, run]) => ({ name, run, times: [] as number[] }));
  const expected = await runs[0].run();
  for (const { run } of runs) assert.deepStrictEqual(await run(), expected);
  for (let round = -3; round < 9; round++) {
    runs.push(runs.shift()!);
    for (const { run, times } of runs) {
      const start = performance.now();
      for (let i = 0; i < batch; i++) await run();
      if (round >= 0) times.push((performance.now() - start) / batch);
    }
  }
  console.log(
    label,
    ...runs.map(({ name, times }) => `${name}=${times.sort((a, b) => a - b)[4].toFixed(4)}`)
  );
}

// JSON payload fingerprints from the original extractors, ordered by fixture below.
const baseline: Record<string, string[]> = {
  shopbase: ['234e959877ec3dad', '37c68426296c0ca7', '51821e46fa8be191'],
  shadowshop: ['3a37a356172e6aa3', 'b3e7c8b205cd0af1', '8bbec7f02ba80c02'],
  alibaba1688: ['8c4e95db96de9486', '2f90776de36abcdf', '631daf7fc7f5bf16'],
};
console.log(process.version, 'median ms/call, 3 warmup + 9 measured batches');
for (const [fixture, [size, count]] of [
  [6, 12],
  [1000, 4000],
  [1000, 1],
].entries()) {
  const values = Array.from({ length: size }, (_, i) => ({
    id: i + 1,
    name: `color${i}`,
    imageUrl: `//cdn.example/${i}.jpg`,
  }));
  const variants = Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    price: 12,
    option1: size - (i % size),
  }));
  const product = { id: 1, title: 'shirt', options: [{ name: 'color', values }], variants };
  const current = {
    id: 1,
    name: 'shirt',
    configurable_options: [
      {
        attribute_code: 'option1',
        label: 'color',
        values: values.map((v) => ({ value_index: v.id, label: v.name })),
      },
    ],
    configurable_children: variants,
  };
  const offerDetail = {
    subject: 'shirt',
    imageList: values.map((v) => ({ fullPathImageURI: v.imageUrl })),
    skuProps: [{ prop: 'color', value: values }],
  };
  const skuInfoMap = Object.fromEntries(
    variants.map((v) => [
      v.id,
      { skuId: v.id, price: v.price, specAttrs: values[v.option1 - 1].name },
    ])
  );
  const result = {
    global: { globalData: { model: { offerDetail } } },
    data: { Root: { fields: { dataJson: { skuModel: { skuInfoMap } } } } },
  };
  const doc = (text: string) =>
    new JSDOM(`<script id="__INITIAL_STATE__">${text}</script>`).window.document;
  const base = doc(JSON.stringify({ product: { product } }));
  const shadow = doc('window.__INITIAL_STATE__=' + JSON.stringify({ product: { current } }));
  const ali = doc('window.context=fn(contextPath,' + JSON.stringify({ result }) + ');');
  const url = 'https://example.org/products/shirt';
  const label = `${size} values / ${count} variants`;
  const batch = size < 10 ? 50 : 1;
  const paths = {
    shopbase: () => extractShopbaseProduct(url, base),
    shadowshop: () => extractShadowshopProduct(url, shadow),
    alibaba1688: () => extractAlibaba1688Product('https://detail.1688.com/offer/123.html', ali),
  };
  for (const [name, run] of Object.entries(paths)) {
    const payload = await run();
    assert.equal(payload.product.variants.length, count);
    assert.equal(payload.product.variants[0].options[0].value, values[size - 1].name);
    if (name === 'alibaba1688')
      assert.equal(payload.product.variants[0].source_image_id, String(size));
    assert.equal(
      createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16),
      baseline[name][fixture],
      name
    );
    await measure(label, { [name]: run }, batch);
  }
  for (const stride of [1, 71]) {
    const rows = values.map((v) => ({ ...v, id: v.id * stride }));
    const ids = variants.map((v) => v.option1 * stride);
    await measure(
      'option lookup stride=' + stride,
      {
        find: () => ids.map((id) => rows.find((x) => x.id === id)?.name),
        map: () => {
          const index = new Map<number, (typeof rows)[number]>();
          for (const x of rows) if (!index.has(x.id)) index.set(x.id, x);
          return ids.map((id) => index.get(id)?.name);
        },
        object: () => {
          const index: Record<number, (typeof rows)[number]> = Object.create(null);
          for (const x of rows) index[x.id] ??= x;
          return ids.map((id) => index[id]?.name);
        },
        production: () => {
          const lookup = optionValueLookup(rows, 'id', count);
          return ids.map((id) => lookup(id)?.name);
        },
      },
      batch * 3
    );
  }
  const images = values.map((v) => normalizeSrc(v.imageUrl));
  await measure(
    'swatch lookup',
    {
      find: () =>
        values.map((v) => images.findIndex((src) => src === normalizeSrc(v.imageUrl)) + 1),
      normalized: () => values.map((v) => images.indexOf(normalizeSrc(v.imageUrl)) + 1),
      map: () => {
        const index = new Map<string, number>();
        images.forEach((src, i) => index.set(src, i + 1));
        return values.map((v) => index.get(normalizeSrc(v.imageUrl)) ?? 0);
      },
    },
    batch
  );
}

for (const count of [1, 4000]) {
  const images = Array.from({ length: 1000 }, (_, i) => ({
    source_image_id: String(i),
    position: i + 1,
    src: 'https://example.test/' + i,
  }));
  const ids = Array.from({ length: count }, (_, i) => String(i % 1000));
  await measure(
    'image ids ' + count,
    {
      some: () =>
        ids.map((id) => (images.some((image) => image.source_image_id === id) ? id : undefined)),
      set: () => {
        const index = new Set(images.map((image) => image.source_image_id));
        return ids.map((id) => (index.has(id) ? id : undefined));
      },
      production: () => ids.map(imageIdLookup(images)),
    },
    count === 1 ? 100 : 3
  );
}
