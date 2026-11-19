import type { EpicElement, EpicResponse } from "../src/collectors/epic.js";

/** Builds one Steam search result row in the same shape as store.steampowered.com/search/results. */
export function steamRow(options: {
  appId: number | string; title: string; discount: number; finalCents: number;
  original?: string; final?: string; bundle?: boolean;
}): string {
  const idAttr = options.bundle ? `data-ds-bundleid="${options.appId}"` : `data-ds-appid="${options.appId}" data-ds-itemkey="App_${options.appId}"`;
  const discountBlock = options.discount
    ? `<div class="discount_block search_discount_block" data-price-final="${options.finalCents}" data-bundlediscount="0" data-discount="${options.discount}"><div class="discount_pct" aria-hidden="true">-${options.discount}%</div><div class="discount_prices" aria-hidden="true"><div class="discount_original_price">${options.original ?? ""}</div><div class="discount_final_price">${options.final ?? ""}</div></div></div>`
    : `<div class="discount_block search_discount_block no_discount" data-price-final="${options.finalCents}" data-discount="0"><div class="discount_prices"><div class="discount_final_price">${options.final ?? ""}</div></div></div>`;
  return `<a href="https://store.steampowered.com/app/${options.appId}/x/?snr=1_7_7"
       ${idAttr} class="search_result_row ds_collapse_flag " data-search-page="1">
    <div class="search_capsule"><img src="https://example.invalid/capsule.jpg" ></div>
    <div class="responsive_search_name_combined">
      <div class="search_name ellipsis"><span class="title">${options.title}</span></div>
      <div class="search_price_discount_combined responsive_secondrow" data-price-final="${options.finalCents}">
        <div class="search_discount_and_price responsive_secondrow">${discountBlock}</div>
      </div>
    </div>
  </a>\n`;
}

export function steamSearchPayload(rows: string[]): { success: number; results_html: string; total_count: number } {
  return { success: 1, results_html: `\n<!-- List Items -->\n${rows.join("")}<!-- End List Items -->`, total_count: rows.length };
}

type Offer = { startDate: string; endDate: string };
export function epicElement(options: {
  id: string; title: string; original: number; final: number; fmtOriginal: string; fmtFinal: string;
  slug?: string; offers?: Offer[]; upcoming?: Offer[];
}) {
  return {
    id: options.id,
    title: options.title,
    productSlug: null,
    offerMappings: options.slug ? [{ pageSlug: options.slug, pageType: "productHome" }] : [],
    catalogNs: { mappings: [] },
    keyImages: [
      { type: "OfferImageTall", url: `https://cdn.example.invalid/${options.id}-tall.jpg` },
      { type: "OfferImageWide", url: `https://cdn.example.invalid/${options.id}-wide.jpg` },
    ],
    price: { totalPrice: {
      originalPrice: options.original, discountPrice: options.final, discount: options.original - options.final,
      fmtPrice: { originalPrice: options.fmtOriginal, discountPrice: options.fmtFinal, intermediatePrice: options.fmtFinal },
    } },
    promotions: {
      promotionalOffers: options.offers ? [{ promotionalOffers: options.offers }] : [],
      upcomingPromotionalOffers: options.upcoming ? [{ promotionalOffers: options.upcoming }] : [],
    },
  };
}

export function epicPayload(elements: unknown[]): EpicResponse {
  return { data: { Catalog: { searchStore: { elements: elements as EpicElement[] } } } };
}

export interface RecordedRequest { url: string; method: string; body?: unknown }

/**
 * Replaces global fetch with a router. Every request is recorded; unmatched URLs fail the test
 * loudly so nothing can ever reach a real Discord webhook or store from the test suite.
 */
export function mockFetch(routes: Array<[(url: string) => boolean, (request: RecordedRequest) => Response | Promise<Response>]>) {
  const original = globalThis.fetch;
  const requests: RecordedRequest[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const request: RecordedRequest = {
      url, method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    requests.push(request);
    const route = routes.find(([matches]) => matches(url));
    if (!route) throw new Error(`Unexpected fetch in test: ${url}`);
    return route[1](request);
  }) as typeof fetch;
  return { requests, restore: () => { globalThis.fetch = original; } };
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** xbox.com sales page: product data lives in `window.__PRELOADED_STATE__` (with "}" and quotes inside strings). */
export function xboxProduct(options: {
  id: string; title: string; msrp: number; price: number; currency?: "INR" | "USD"; kind?: string;
  discount?: number; end?: string; platforms?: string[];
}) {
  return {
    productId: options.id,
    title: options.title,
    productKind: options.kind ?? "Game",
    availableOn: options.platforms ?? ["XboxSeriesX", "XboxOne", "PC"],
    shortDescription: "Has a } brace and \"quotes\" to make sure parsing is string-aware {",
    images: { superHeroArt: { url: `https://store-images.example/${options.id}-hero.jpg` }, boxArt: { url: `https://store-images.example/${options.id}-box.jpg` } },
    specificPrices: { purchaseable: [{
      discountPercentage: options.discount ?? ((options.msrp - options.price) / options.msrp) * 100 + 0.004,
      listPrice: options.price, msrp: options.msrp, currency: options.currency ?? "INR",
      endDateUtc: options.end ?? "11/24/2026 09:59:59",
    }] },
  };
}

export function xboxPage(products: ReturnType<typeof xboxProduct>[]): string {
  const state = {
    core2: { products: { productSummaries: {} } },
    content: { products: { productSummaries: Object.fromEntries(products.map((p) => [p.productId, p])) } },
  };
  return `<!doctype html><html><head><script>window.__PRELOADED_STATE__ = ${JSON.stringify(state)};
    window.env = {"A":"b"};</script></head><body></body></html>`;
}

export function nintendoProduct(options: {
  nsuid: string; title: string; regular: number; final: number; urlKey?: string | null; dlcType?: string | null;
  category?: string; end?: string; platform?: string;
}) {
  return {
    name: options.title,
    nsuid: options.nsuid,
    urlKey: options.urlKey === undefined ? `${options.nsuid}-switch` : options.urlKey,
    dlcType: options.dlcType ?? null,
    platform: options.platform ?? "Nintendo Switch",
    topLevelCategory: { code: options.category ?? "GAMES" },
    prices: {
      currency: "USD", discounted: options.final < options.regular, regularPrice: options.regular, finalPrice: options.final,
      percentOff: ((options.regular - options.final) / options.regular) * 100,
    },
    eshopDetails: { discountPriceEnd: options.end ?? "2026-11-30T07:59:59Z" },
    productImage: { publicId: `store/software/switch/${options.nsuid}/hash` },
  };
}

export function nintendoPage(products: ReturnType<typeof nintendoProduct>[]): string {
  const data = { props: { pageProps: { page: { content: { merchandisedGrid: products } } } } };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

export const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html" } });
