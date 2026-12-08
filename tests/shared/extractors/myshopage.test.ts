import fc from 'fast-check';
import { describe, it, expect, vi } from 'vitest';
import { extractMyShopageProduct } from '@/shared/extractors/myshopage';

vi.mock('@/shared/storage', () => import('./storage.mock'));

const productPayload = String.raw`window.__NUXT__=(function(a,b){return {layout:"default",data:[{detailComponentName:"detail",info:{productId:a,description:"<p>Test <img src=\"//cdn.myshopage.com/desc.jpg\" data-src=\"https:\u002F\u002Fcdn.myshopage.com\u002Fdesc-2.jpg\"></p>",mobileDescription:null,marketPrice:39.99,maxPrice:34.99,minPrice:19.99,name:b,subName:null,status:"ONSELL",options:[{position:1,name:"QTY",values:["1 pc","2 pcs"]}],metaTitle:b,handle:"demo-product",file:{url:"https:\u002F\u002Fcdn.myshopage.com\u002F1.jpg",ext:"jpg"},imgCollection:{items:[{itemId:"img-2",link:"https:\u002F\u002Fcdn.myshopage.com\u002F2.jpg",sortOrder:1,title:"second",file:{url:"https:\u002F\u002Fcdn.myshopage.com\u002F2.jpg",ext:"jpg"}},{itemId:"img-1",link:"https:\u002F\u002Fcdn.myshopage.com\u002F1.jpg",sortOrder:0,title:"main",file:{url:"https:\u002F\u002Fcdn.myshopage.com\u002F1.jpg",ext:"jpg"}}]},brand:{name:"DemoBrand"},categories:[{name:"Home"}],tags:[{name:"smart home"}],combines:[{combineId:"v1",title:"1 pc",option1:"1 pc",option2:null,option3:null,price:19.99,marketPrice:39.99,sku:"SKU-1",weight:0,status:"ACTIVE",collItemId:"img-1",images:[{url:"https:\u002F\u002Fcdn.myshopage.com\u002F1.jpg"}]},{combineId:"v2",title:"2 pcs",option1:"2 pcs",option2:null,option3:null,price:29.99,marketPrice:null,sku:"",weight:120,status:"ACTIVE",collItemId:"img-2",images:[]},{combineId:"v3",title:"3 pcs",option1:"3 pcs",price:34.99,marketPrice:69.99,sku:"SKU-3",status:"INACTIVE",collItemId:"img-1",images:[]}],price:19.99}}]}}( "1154136723191332866", "Tragbarer Luftbefeuchter" ));`;

function createDocWithPayload(payload: string): Document {
  const doc = document.implementation.createHTMLDocument('MyShopage Product');
  const script = doc.createElement('script');
  script.textContent = payload;
  doc.body.appendChild(script);
  return doc;
}

describe('extractMyShopageProduct', () => {
  it('reads product from inline window.__NUXT__ payload', () => {
    const doc = createDocWithPayload(productPayload);

    const payload = extractMyShopageProduct(
      'https://www.freudewing.de/products/tragbarer--aufladbarer-luftbefeuchter-mit-feuchtigkeitsfunktion-1',
      doc
    );

    expect(payload.platform).toBe('myshopage');
    expect(payload.source_product_id).toBe('1154136723191332866');
    expect(payload.product.title).toBe('Tragbarer Luftbefeuchter');
    expect(payload.product.handle).toBe('demo-product');
    expect(payload.product.description_html).toBe(
      '<p>Test <img src="https://cdn.myshopage.com/desc.jpg"></p>'
    );
    expect(payload.product.vendor).toBe('DemoBrand');
    expect(payload.product.product_type).toBe('Home');
    expect(payload.product.tags).toEqual(['smart home']);
    expect(payload.product.options).toEqual([
      { name: 'QTY', position: 1, values: ['1 pc', '2 pcs'] },
    ]);
  });

  it('sorts images by sortOrder and normalizes protocol-relative URLs', () => {
    const doc = createDocWithPayload(productPayload);
    const payload = extractMyShopageProduct('https://example.com/products/demo', doc);

    expect(payload.product.images).toEqual([
      {
        source_image_id: 'img-1',
        position: 1,
        src: 'https://cdn.myshopage.com/1.jpg',
        alt: 'main',
        type: 'image',
      },
      {
        source_image_id: 'img-2',
        position: 2,
        src: 'https://cdn.myshopage.com/2.jpg',
        alt: 'second',
        type: 'image',
      },
    ]);
  });

  it('maps active combines to variants and skips inactive ones', () => {
    const doc = createDocWithPayload(productPayload);
    const payload = extractMyShopageProduct('https://example.com/products/demo', doc);

    expect(payload.product.variants).toHaveLength(2);

    expect(payload.product.variants[0]).toMatchObject({
      source_variant_id: 'v1',
      position: 1,
      title: '1 pc',
      price: '19.99',
      compare_at_price: '39.99',
      sku: 'SKU-1',
      options: [{ name: 'QTY', value: '1 pc' }],
      source_image_id: 'img-1',
      grams: 0,
      weight: 0,
      weight_unit: 'g',
    });

    expect(payload.product.variants[1]).toMatchObject({
      source_variant_id: 'v2',
      position: 2,
      title: '2 pcs',
      price: '29.99',
      // marketPrice 为空时回退到售价
      compare_at_price: '29.99',
      sku: undefined,
      options: [{ name: 'QTY', value: '2 pcs' }],
      source_image_id: 'img-2',
      grams: 120,
      weight: 120,
      weight_unit: 'g',
    });
  });

  it('creates a default variant when combines is missing', () => {
    const payload = String.raw`window.__NUXT__=(function(a,b){return {data:[{info:{productId:a,name:b,handle:"single",price:9.9,marketPrice:null,description:null,options:[],imgCollection:{items:[]},file:{url:"https:\u002F\u002Fcdn.myshopage.com\u002Fonly.jpg",ext:"jpg"}}}]}}( "42", "Single Product" ));`;
    const doc = createDocWithPayload(payload);

    const result = extractMyShopageProduct('https://example.com/products/single', doc);

    expect(result.product.variants).toEqual([
      {
        position: 1,
        title: 'Default Title',
        price: '9.90',
        compare_at_price: '9.90',
        sku: undefined,
        options: [{ name: 'Title', value: 'Default Title' }],
        grams: 0,
        weight: null,
        weight_unit: 'g',
      },
    ]);
    // 无图集时回退到商品主图
    expect(result.product.images).toHaveLength(1);
    expect(result.product.images[0].src).toBe('https://cdn.myshopage.com/only.jpg');
  });

  it('falls back to URL handle when payload has no handle', () => {
    const payload = String.raw`window.__NUXT__=(function(a){return {data:[{info:{productId:a,name:"No Handle",price:1,combines:[],options:[]}}]}}( "7" ));`;
    const doc = createDocWithPayload(payload);

    const result = extractMyShopageProduct('https://example.com/products/from-url', doc);
    expect(result.product.handle).toBe('from-url');
  });

  it('supports a plain object payload without the function wrapper', () => {
    const payload = String.raw`window.__NUXT__={data:[{info:{productId:"9",name:"Plain Object",handle:"plain",price:5,options:[],combines:[]}}]};`;
    const doc = createDocWithPayload(payload);

    const result = extractMyShopageProduct('https://example.com/products/plain', doc);
    expect(result.product.title).toBe('Plain Object');
    expect(result.product.variants[0].price).toBe('5.00');
  });

  it('throws when window.__NUXT__ script is missing', () => {
    const doc = document.implementation.createHTMLDocument('Empty');

    expect(() => extractMyShopageProduct('https://example.com/products/test', doc)).toThrow(
      '页面未找到 window.__NUXT__ 数据'
    );
  });

  it('throws when payload has no product info', () => {
    const payload = String.raw`window.__NUXT__=(function(){return {data:[{detailComponentName:"detail"}]}}());`;
    const doc = createDocWithPayload(payload);

    expect(() => extractMyShopageProduct('https://example.com/products/test', doc)).toThrow(
      '页面 __NUXT__ 中未找到商品数据'
    );
  });

  it('uses Nuxt function argument values for shorthand product fields', () => {
    fc.assert(
      fc.property(fc.uuid(), fc.nat(), (id, n) => {
        const title = 'Product ' + n;
        const script =
          'window.__NUXT__=(function(productId,name){return {data:[{info:{productId,name,price:1}}]}}(' +
          JSON.stringify(id) +
          ',' +
          JSON.stringify(title) +
          '));';
        const result = extractMyShopageProduct(
          'https://store.example/products/test',
          createDocWithPayload(script)
        );
        expect(result.source_product_id).toBe(id);
        expect(result.product.title).toBe(title);
      })
    );
  });
});
