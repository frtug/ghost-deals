import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchSteamDeals, parseSteamSearchHtml } from "../src/collectors/steam.js";
import { json, mockFetch, steamRow, steamSearchPayload } from "./helpers.js";

describe("parseSteamSearchHtml", () => {
  it("reads app id, title, discount and prices from search rows", () => {
    const rows = parseSteamSearchHtml(steamSearchPayload([
      steamRow({ appId: 2909400, title: "FINAL FANTASY VII REBIRTH", discount: 85, finalCents: 52400, original: "₹3,499.00", final: "₹524.00" }),
      steamRow({ appId: 10, title: "Tom &amp; Jerry&#39;s &quot;Game&quot;", discount: 40, finalCents: 100, original: "₹2.00", final: "₹1.00" }),
    ]).results_html);
    assert.deepEqual(rows[0], {
      appId: "2909400", title: "FINAL FANTASY VII REBIRTH", discountPercent: 85, isFree: false,
      regularPrice: "₹3,499.00", salePrice: "₹524.00",
    });
    assert.equal(rows[1]!.title, `Tom & Jerry's "Game"`);
  });

  it("marks 100% discounts as free", () => {
    const [row] = parseSteamSearchHtml(steamRow({ appId: 5, title: "Giveaway", discount: 100, finalCents: 0, original: "₹500.00", final: "Free" }));
    assert.equal(row!.isFree, true);
  });

  it("does not treat permanently free-to-play games (no discount) as giveaways", () => {
    const [row] = parseSteamSearchHtml(steamRow({ appId: 6, title: "F2P", discount: 0, finalCents: 0, final: "Free to Play" }));
    assert.equal(row!.isFree, false);
    assert.equal(row!.discountPercent, 0);
  });

  it("skips bundles, packages and junk", () => {
    const html = steamRow({ appId: 7, title: "Bundle", discount: 90, finalCents: 1, bundle: true }) + "<a href='x'>not a row</a>";
    assert.deepEqual(parseSteamSearchHtml(html), []);
    assert.deepEqual(parseSteamSearchHtml(""), []);
  });
});

describe("fetchSteamDeals", () => {
  let restore = () => {};
  afterEach(() => restore());

  it("merges IN + US prices, free games, and featured end dates", async () => {
    const mock = mockFetch([
      [(u) => u.includes("search/results") && u.includes("cc=in") && u.includes("maxprice=free"),
        () => json(steamSearchPayload([steamRow({ appId: 1, title: "Free One", discount: 100, finalCents: 0, original: "₹100.00", final: "Free" })]))],
      [(u) => u.includes("search/results") && u.includes("cc=in"),
        () => json(steamSearchPayload([
          steamRow({ appId: 1, title: "Free One", discount: 100, finalCents: 0, original: "₹100.00", final: "Free" }),
          steamRow({ appId: 2, title: "Big Sale", discount: 75, finalCents: 25000, original: "₹1,000.00", final: "₹250.00" }),
        ]))],
      [(u) => u.includes("search/results") && u.includes("cc=us") && !u.includes("maxprice"),
        () => json(steamSearchPayload([steamRow({ appId: 2, title: "Big Sale", discount: 75, finalCents: 499, original: "$19.99", final: "$4.99" })]))],
      [(u) => u.includes("search/results") && u.includes("cc=us"), () => json(steamSearchPayload([]))],
      [(u) => u.includes("featuredcategories"),
        () => json({ specials: { items: [{ id: 2, discount_expiration: 1_800_000_000, header_image: "https://img.example/2.jpg" }] } })],
    ]);
    restore = mock.restore;

    const deals = await fetchSteamDeals();
    assert.equal(deals.length, 2, "duplicate app ids across searches are collapsed");
    const free = deals.find((d) => d.id === "1")!;
    assert.equal(free.isFree, true);
    assert.equal(free.discountPercent, 100);
    assert.equal(free.salePrice, "Free");
    const sale = deals.find((d) => d.id === "2")!;
    assert.equal(sale.salePriceUSD, "$4.99");
    assert.equal(sale.regularPriceUSD, "$19.99");
    assert.equal(sale.endsAt, new Date(1_800_000_000_000).toISOString());
    assert.equal(sale.imageUrl, "https://img.example/2.jpg");
    assert.equal(sale.url, "https://store.steampowered.com/app/2/");
  });

  it("still returns deals when the optional US / featured / free requests fail", async () => {
    const mock = mockFetch([
      [(u) => u.includes("cc=in") && !u.includes("maxprice") && u.includes("search/results"),
        () => json(steamSearchPayload([steamRow({ appId: 3, title: "Sale", discount: 90, finalCents: 100, original: "₹10.00", final: "₹1.00" })]))],
      [() => true, () => new Response("down", { status: 503 })],
    ]);
    restore = mock.restore;
    const deals = await fetchSteamDeals();
    assert.equal(deals.length, 1);
    assert.equal(deals[0]!.salePriceUSD, undefined);
    assert.match(deals[0]!.imageUrl!, /apps\/3\/header\.jpg$/);
  });

  it("fails when the main India search is down or malformed", async () => {
    const mock = mockFetch([[() => true, () => new Response("nope", { status: 500 })]]);
    restore = mock.restore;
    await assert.rejects(fetchSteamDeals(), /HTTP 500/);
    mock.restore();
    restore = mockFetch([[() => true, () => json({ success: 2 })]]).restore;
    await assert.rejects(fetchSteamDeals(), /unexpected payload/);
  });
});
