import { describe, expect, it, vi } from 'vitest';
import { extractAmazonProduct } from '@/shared/extractors/amazon';
import { extractAlibaba1688Product } from '@/shared/extractors/alibaba1688';
import { detectPlatformByHtml, detectPlatformByUrl } from '@/shared/platform';

import { extractShopifyProduct } from '@/shared/extractors/shopify';
import { extractMyShopageProduct } from '@/shared/extractors/myshopage';

vi.mock('@/shared/storage', () => import('./storage.mock'));

it('serializes the Shopify whitelist and drops dangling image references', async () => {
  const product = {
    id: 123,
    title: 'Shirt',
    body_html: '<p>Cotton</p>',
    options: [
      { name: 'Color', values: ['Black', 'White'] },
      { name: 'Size', values: ['M'] },
    ],
    images: [{ id: 111, src: '//cdn.example/shirt.jpg', categories: ['old'] }],
    variants: ['Black', 'White'].map((color, i) => ({
      id: i + 1,
      title: `${color} / M`,
      option1: color,
      option2: 'M',
      option3: null,
      price: 29.99,
      compare_at_price: 39.99,
      image_id: 111 + i,
      grams: 200,
      main_sku: 'legacy',
      taxable: true,
      tax_code: 'legacy',
      presentment_prices: [],
    })),
  };
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ product }));
  try {
    const source = 'https://example.com/products/shirt';
    const payload = await extractShopifyProduct(source);
    expect(JSON.parse(JSON.stringify(payload))).toStrictEqual({
      platform: 'shopify',
      source_product_id: '123',
      source_url: source,
      product: {
        title: 'Shirt',
        description_html: '<p>Cotton</p>',
        options: [
          { name: 'Color', position: 1, values: ['Black', 'White'] },
          { name: 'Size', position: 2, values: ['M'] },
        ],
        images: [
          {
            source_image_id: '111',
            position: 1,
            src: 'https://cdn.example/shirt.jpg',
            type: 'image',
          },
        ],
        variants: ['Black', 'White'].map((color, i) => ({
          source_variant_id: String(i + 1),
          position: i + 1,
          title: `${color} / M`,
          price: '29.99',
          compare_at_price: '39.99',
          grams: 200,
          weight: null,
          options: [
            { name: 'Color', value: color },
            { name: 'Size', value: 'M' },
          ],
          ...(i === 0 ? { source_image_id: '111' } : {}),
        })),
      },
    });
  } finally {
    request.mockRestore();
  }
});

it('MyShopage keeps all inactive combines and uses product market price only for a sole combine', () => {
  const combines = ['Red', 'Blue'].map((option1, i) => ({
    combineId: String(i + 1),
    option1,
    option2: 'M',
    option3: 'Cotton',
    price: 15,
    status: 'INACTIVE',
  }));
  for (const count of [1, 2]) {
    const info = {
      name: 'Shirt',
      productId: '123',
      marketPrice: 40,
      combines: combines.slice(0, count),
      options: [
        { name: 'Color', values: ['Red', 'Blue'] },
        { name: 'Size', values: ['M'] },
        { name: 'Fabric', values: ['Cotton'] },
      ],
      mobileDescription: '<img data-original="//cdn.example/mobile.jpg">',
      file: { url: '//cdn.example/main.jpg' },
    };
    const doc = page(`<script>window.__NUXT__=${JSON.stringify({ data: [{ info }] })};</script>`);
    const { product } = extractMyShopageProduct('https://example.com/products/shirt', doc);
    expect(product.description_html).toBe('<img src="https://cdn.example/mobile.jpg">');
    expect(product.images[0].src).toBe('https://cdn.example/main.jpg');
    expect(product.variants).toHaveLength(count);
    product.variants.forEach((v, i) => {
      expect(v.compare_at_price).toBe(count === 1 ? '40.00' : '15.00');
      expect(v.options).toEqual([
        { name: 'Color', value: combines[i].option1 },
        { name: 'Size', value: 'M' },
        { name: 'Fabric', value: 'Cotton' },
      ]);
    });
  }
});

const url = 'https://amazon.com/dp/B000000099?ref=shop';
const core = `<div id="corePrice_feature_div">
  <span class="a-price"><span class="a-offscreen">$25</span></span>
  <span class="a-price a-text-price"><span class="a-offscreen">$30</span></span></div>`;
const gallery = `<script>var data = {'colorImages': {'initial': [
  {"variant":"MAIN","hiRes":"//img/main.jpg"}]}, 'video': {"src":"//img/video.mp4"}}</script>`;

function page(html: string) {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML = html;
  return doc;
}

function matrix(data: object, extra = '', title = 'Ring') {
  return page(`<h1 id="productTitle">${title}</h1>${core}${extra}
    <script>P.register('twister-js-init-dpx-data', function(){var dataToReturn = ${JSON.stringify(data)};});</script>`);
}

describe('Amazon extraction contracts', () => {
  it('identifies regional domains at label boundaries', () => {
    const regions =
      'com ca com.mx com.br co.uk de fr it es nl se pl com.be ie com.tr ae sa eg in co.jp sg com.au co.za cn';
    for (const region of regions.split(' ')) {
      for (const prefix of ['', 'www.', 'smile.', 'm.']) {
        expect(detectPlatformByUrl(`https://${prefix}amazon.${region}/dp/0735211299`)).toBe(
          'amazon'
        );
      }
      expect(detectPlatformByUrl(`https://amazon.${region}.example/dp/0735211299`)).toBeNull();
    }
  });

  it.each(['images-na.ssl-images-amazon.com', 'm.media-amazon.com', 'AmazonUI'])(
    'uses marker %s only after other fingerprints',
    (marker) => {
      expect(detectPlatformByHtml(marker)).toBe('amazon');
      expect(detectPlatformByHtml(`${marker} cdn.myshopage.com`)).toBe('myshopage');
    }
  );

  it('orders 49 combinations, links swatches by coverage and makes no requests', () => {
    const sizes = ['6', '7', '8', '9', '10', '11', '12'];
    const finishes = ['Gold', 'Black', 'Kit', 'Blue', 'Silver', 'Red', 'White'];
    const rows = sizes.flatMap((size, i) =>
      finishes.map((finish, j) => ({
        id: `B0${String(i * 7 + j).padStart(8, '0')}`,
        combo: `0_${i}_${j}`,
        values: ['Ring', size, finish],
      }))
    );
    const reversed = [...rows].reverse();
    const doc = matrix(
      {
        dimensions: ['style', 'size', 'finish'],
        variationDisplayLabels: { style: 'Style', size: 'Size', finish: 'Finish' },
        variationValues: { style: ['Ring'], size: sizes, finish: finishes },
        dimensionValuesDisplayData: Object.fromEntries(reversed.map((r) => [r.id, r.values])),
        dimensionToAsinMap: Object.fromEntries(reversed.map((r) => [r.combo, r.id])),
        currentAsin: rows[18].id,
        parentAsin: 'B0H33QSLRB',
      },
      `${gallery}<a id="bylineInfo">Brand: Oura</a><table><tr><th>UPC</th><td>00112233</td></tr></table>
      <img class="swatch-image" alt="Ring" src="//img/style.jpg">
      <img class="swatch-image" alt="Silver" src="//img/silver.jpg">
      <img class="swatch-image" alt="Black" src="//img/black._SS64_.jpg">
      <img id="inline-twister-image-1" alt="Gold" src="//img/gold._SS64_.jpg">`,
      'Oura   Ring 5 - SILVER - size   8 - Silver - Ring case'
    );
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected request'));
    try {
      const payload = extractAmazonProduct(url, doc);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(payload).toMatchObject({
        platform: 'amazon',
        source_url: url,
        source_product_id: 'B0H33QSLRB',
      });
      const { product } = payload;
      const title = 'Oura Ring 5 - Silver - Ring case';
      expect(product).toMatchObject({ title, handle: 'b0h33qslrb', vendor: 'Oura' });
      expect(product.tags).toBeUndefined();
      expect(product.published_scope).toBeUndefined();
      expect(product.options).toEqual([
        { name: 'Style', position: 1, values: ['Ring'] },
        { name: 'Size', position: 2, values: sizes },
        { name: 'Finish', position: 3, values: finishes },
      ]);
      expect(product.images).toEqual([
        {
          source_image_id: 'MAIN',
          position: 1,
          type: 'image',
          alt: title,
          src: 'https://img/main.jpg',
        },
        ...['Gold', 'Black'].map((f, i) => ({
          source_image_id: `swatch:${f}`,
          position: i + 2,
          type: 'image',
          alt: `${title} (${f})`,
          src: `https://img/${f.toLowerCase()}._SL1500_.jpg`,
        })),
      ]);
      expect(product.variants).toHaveLength(49);
      rows.forEach(({ id, values }, i) => {
        const variant = product.variants[i];
        expect(variant).toMatchObject({
          source_variant_id: id,
          sku: id,
          position: i + 1,
          title: values.join(' / '),
          price: '25.00',
          compare_at_price: '30.00',
          options: ['Style', 'Size', 'Finish'].map((name, j) => ({ name, value: values[j] })),
        });
        expect(variant.barcode).toBe(i === 18 ? '00112233' : undefined);
        const links: Record<string, string> = {
          Silver: 'MAIN',
          Gold: 'swatch:Gold',
          Black: 'swatch:Black',
        };
        expect(variant.source_image_id).toBe(links[values[2]]);
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('skips malformed rows, orders numeric tuples before unmapped IDs and deduplicates values', () => {
    const doc = matrix(
      {
        dimensions: ['fit'],
        variationValues: { fit: ['Z', 'A', 'Z', 'C', 'B'] },
        dimensionValuesDisplayData: { D: ['B'], C: ['C'], bad: ['x', 'y'], A: ['A'], Z: ['Z'] },
        dimensionToAsinMap: { '10': 'A', '2': 'Z' },
      },
      gallery
    );
    const { product } = extractAmazonProduct(url, doc);
    expect(product.options).toEqual([{ name: 'fit', position: 1, values: ['Z', 'A', 'C', 'B'] }]);
    expect(product.variants.map((v) => [v.position, v.sku, v.source_image_id])).toEqual([
      [1, 'Z', undefined],
      [2, 'A', undefined],
      [3, 'C', undefined],
      [4, 'D', undefined],
    ]);
  });

  it.each([{ dimensions: ['x'] }, { dimensionValuesDisplayData: { A: ['1'] } }])(
    'defaults an incomplete matrix %j',
    (data) => {
      const { product } = extractAmazonProduct(url, matrix(data));
      expect(product.options).toEqual([]);
      expect(product.variants).toMatchObject([{ sku: 'B000000099', title: 'Default Title' }]);
    }
  );

  it('uses URL then input for ASIN fallback and omits unavailable fields', () => {
    const doc = page(
      '<input id="ASIN" value="B000000088"><div id="title">Mobile</div><div id="price_inside_buybox">$8</div>'
    );
    for (const [source, id] of [
      [url, 'B000000099'],
      ['https://amazon.com/', 'B000000088'],
    ]) {
      const { product, source_product_id } = extractAmazonProduct(source, doc);
      expect(source_product_id).toBe(id);
      expect(product.title).toBe('Mobile');
      expect(product.product_type).toBeUndefined();
      expect(product.description_html).toBeUndefined();
      expect(product.images).toEqual([]);
      expect(product.variants).toMatchObject([
        {
          sku: id,
          price: '8.00',
          title: 'Default Title',
          grams: 0,
          weight: null,
          weight_unit: 'g',
          options: [{ name: 'Title', value: 'Default Title' }],
        },
      ]);
      expect(product.variants[0].compare_at_price).toBeUndefined();
    }
  });

  it('keeps ordered description sections, normalizes lazy images and omits A+', () => {
    const doc = page(`${core}${gallery}<h1 id="productTitle">Book</h1><div id="aplus">Ad</div>
      <div id="productDescription"><img data-src="//img/detail.jpg"></div>
      <div id="feature-bullets"><ul><li>Item</li></ul></div>`);
    const { product } = extractAmazonProduct(url, doc);
    expect(product.description_html?.replace(/>\s+</g, '><')).toBe(
      '<ul><li>Item</li></ul><img src="https://img/detail.jpg">'
    );
    expect(product.variants[0].source_image_id).toBe('MAIN');
  });

  it('prioritizes visible byline text, then the desktop store link, then the logo title', () => {
    const doc = page(`${core}<h1 id="productTitle">Item</h1>
      <div id="bylineInfo"><style>hidden</style>Marke: Beispiel<script>ignored()</script></div>
      <a id="visitStoreDesktopUrl">Visit the Desktop Store</a>
      <a id="brandLogoBylineLink"><img title="Brand: Logo" alt="Other"></a>`);
    expect(extractAmazonProduct(url, doc).product.vendor).toBe('Marke: Beispiel');
    doc.querySelector('#bylineInfo')?.remove();
    expect(extractAmazonProduct(url, doc).product.vendor).toBe('Desktop');
    doc.querySelector('#visitStoreDesktopUrl')?.remove();
    expect(extractAmazonProduct(url, doc).product.vendor).toBe('Logo');
  });

  it('enforces logo alt length boundary', () => {
    for (const length of [60, 61]) {
      const alt = 'x'.repeat(length);
      const doc = page(
        `${core}<h1 id="productTitle">A</h1><a id="brandLogoBylineLink"><img alt="${alt}"></a>`
      );
      expect(extractAmazonProduct(url, doc).product.vendor).toBe(length === 60 ? alt : undefined);
    }
  });

  it('preserves price precedence independently of DOM order', () => {
    const sources = [
      core,
      '<b id="price_inside_buybox">23</b>',
      '<b id="priceblock_ourprice">22</b>',
      '<b id="priceblock_dealprice">21</b>',
      '<div id="tmmSwatches"><b class="a-offscreen">20</b></div>',
      '<div class="a-price"><b class="a-offscreen">N/A</b><b class="a-offscreen">19</b></div>',
    ];
    ['25', '23', '22', '21', '20', '19'].forEach((price, i) => {
      const doc = page(`<h1 id="productTitle">A</h1>${sources.slice(i).reverse().join('')}`);
      expect(extractAmazonProduct(url, doc).product.variants[0].price).toBe(`${price}.00`);
    });
  });

  function details(rows: string[][]) {
    const doc = page(
      `${core}<h1 id="productTitle">A</h1><table>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`
    );
    return extractAmazonProduct(url, doc).product.variants[0];
  }

  it.each([
    ['Ounces', 'oz', 43],
    ['lbs', 'lb', 680],
    ['gram', 'g', 2],
    ['kg', 'kg', 1500],
  ] as const)(
    'converts localized weight in %s using the first matching row',
    (unit, weight_unit, grams) => {
      expect(
        details([
          ['ARTIKELGEWICHT:', `1,5 ${unit}`],
          ['Artikelgewicht', '9 kg'],
        ])
      ).toMatchObject({ weight: 1.5, weight_unit, grams });
    }
  );

  it('preserves barcode priority and leading zeros', () => {
    const rows = [
      'UPC',
      'EAN',
      'GTIN',
      'Global Trade Identification Number',
      'ISBN-13',
      'ISBN-10',
    ].map((key, i) => [key, `00-123 45${i}`]);
    rows.forEach((_, i) => expect(details(rows.slice(i).reverse()).barcode).toBe(`0012345${i}`));
    expect(details([['GTIN', '00841158002436']]).barcode).toBe('00841158002436');
  });

  it.each(['1234567', '123456789012345', '1234567X'])('omits invalid barcode %s', (value) => {
    expect(details([['UPC', value]]).barcode).toBeUndefined();
  });
});

it('1688 joins imageList by URL independently of SKU and option order, retaining specId only as fallback ID', async () => {
  const imageList = ['main', 'red', 'blue'].map((name) => ({
    fullPathImageURI: `//cdn.example/${name}.jpg`,
  }));
  const offerDetail = {
    offerId: 654593073486,
    subject: 'Beads',
    featureAttributes: [
      { name: '渠道', values: ['ebay', '亚马逊', 'wish', '速卖通'] },
      { name: 'Color', value: 'Red,Blue' },
    ],
    imageList,
    mainImageList: [imageList[0]],
    skuProps: [
      {
        prop: 'Color',
        value: [
          { name: 'Red', imageUrl: imageList[1].fullPathImageURI },
          { name: 'Blue', imageUrl: 'https://cdn.example/blue.jpg' },
        ],
      },
    ],
  };
  const skuInfoMap = {
    blue: {
      specAttrs: 'Blue',
      specId: 'spec-blue',
      price: '0.55',
      canBookCount: 9324,
      cargoNumber: 'GJSW-0248',
    },
    red: { specAttrs: 'Red', specId: 'spec-red', skuId: 123, price: '0.46' },
  };
  const result = {
    global: { globalData: { model: { offerDetail } } },
    data: {
      Root: { fields: { dataJson: { skuModel: { skuInfoMap } } } },
      productPackInfo: { fields: { unitWeight: 0 } },
    },
  };
  const doc = page(
    `<script>window.context=(function(b,d){return d})(window.contextPath,${JSON.stringify({ result })});</script>`
  );
  const { product } = await extractAlibaba1688Product(
    'https://detail.1688.com/offer/654593073486.html',
    doc
  );
  expect(product.options).toEqual([{ name: 'Color', position: 1, values: ['Red', 'Blue'] }]);
  expect(product.images.map((i) => i.src)).toEqual(
    imageList.map((i) => `https:${i.fullPathImageURI}`)
  );
  expect(
    product.variants.map((v) => [
      v.title,
      v.sku,
      v.source_variant_id,
      product.images.find((i) => i.source_image_id === v.source_image_id)?.src,
    ])
  ).toEqual([
    ['Blue', undefined, 'spec-blue', 'https://cdn.example/blue.jpg'],
    ['Red', '123', '123', 'https://cdn.example/red.jpg'],
  ]);
  expect(product.description_html).toBe(
    '<table><tbody><tr><th>渠道</th><td>ebay,亚马逊,wish,速卖通</td></tr></tbody></table>'
  );
  expect(product.variants[0]).toMatchObject({ weight: 0, weight_unit: 'kg', grams: 0 });
  expect(product.variants[0]).not.toHaveProperty('canBookCount');
  expect(product.variants[0]).not.toHaveProperty('cargoNumber');
});
