import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fetchNintendoDeals, parseNintendoDealsPage } from "../src/collectors/nintendo.js";
import { fetchXboxDeals, parseXboxSalesPage } from "../src/collectors/xbox.js";
import { dedupeDeals, dedupeKey } from "../src/services/deals.js";
import { buildEmbed, buildMessages } from "../src/services/discord.js";
import { extractAssignedJson } from "../src/utils/http.js";
import { html, mockFetch, nintendoPage, nintendoProduct, xboxPage, xboxProduct } from "./helpers.js";

describe("extractAssignedJson", () => {
  it("handles braces and escaped quotes inside strings", () => {
    const value = extractAssignedJson(`<script>window.X = {"a":"}{\\"","b":{"c":[1,{"d":2}]}};foo()</script>`, "window.X");
    assert.deepEqual(value, { a: "}{\"", b: { c: [1, { d: 2 }] } });
  });
  it("returns undefined when the marker is missing or the JSON is broken", () => {
    assert.equal(extractAssignedJson("<html></html>", "window.X"), undefined);
    assert.equal(extractAssignedJson("window.X = {\"a\": }", "window.X"), undefined);
  });
});

describe("parseXboxSalesPage", () => {
  it("reads games with prices, discount, end date, image and platforms", () => {
    const [row, ...rest] = parseXboxSalesPage(xboxPage([
      xboxProduct({ id: "9ABC", title: "Skyrim Special Edition", msrp: 2499, price: 499.8, discount: 80, platforms: ["XboxSeriesX", "XboxOne", "PC"] }),
    ]));
    assert.equal(rest.length, 0);
    assert.deepEqual(row, {
      productId: "9ABC", title: "Skyrim Special Edition", discountPercent: 80, isFree: false,
      regularPrice: "₹2,499.00", salePrice: "₹499.80", endsAt: "2026-11-24T09:59:59.000Z",
      imageUrl: "https://store-images.example/9ABC-hero.jpg", platforms: ["Xbox Series X|S", "Xbox One", "PC"],
    });
  });

  it("skips DLC, full-price items and bad prices; marks 100% off as free", () => {
    const rows = parseXboxSalesPage(xboxPage([
      xboxProduct({ id: "dlc", title: "Season Pass", msrp: 1000, price: 100, kind: "Durable" }),
      xboxProduct({ id: "full", title: "Full Price", msrp: 1000, price: 1000 }),
      xboxProduct({ id: "zero", title: "No MSRP", msrp: 0, price: 0 }),
      xboxProduct({ id: "free", title: "Giveaway", msrp: 1000, price: 0 }),
    ]));
    assert.deepEqual(rows.map((r) => [r.productId, r.isFree, r.discountPercent, r.salePrice]), [["free", true, 100, "Free"]]);
  });

  it("ignores an unparseable end date instead of crashing", () => {
    const [row] = parseXboxSalesPage(xboxPage([xboxProduct({ id: "x", title: "X", msrp: 100, price: 10, end: "12/31/9998 23:59:59" })]));
    assert.equal(row!.endsAt, undefined);
  });

  it("throws a clear error if xbox.com changes its page layout", () => {
    assert.throws(() => parseXboxSalesPage("<html>redesigned</html>"), /no longer contains product data/);
  });
});

describe("parseNintendoDealsPage", () => {
  it("reads games, skips DLC/non-games/no-discount, builds link and 16:9 image", () => {
    const deals = parseNintendoDealsPage(nintendoPage([
      nintendoProduct({ nsuid: "7001", title: "Dragon's Dogma: Dark Arisen", regular: 29.99, final: 4.99 }),
      nintendoProduct({ nsuid: "7002", title: "Some DLC Pack", regular: 9.99, final: 1.99, dlcType: "Individual" }),
      nintendoProduct({ nsuid: "7003", title: "Amiibo", regular: 15, final: 5, category: "MERCHANDISE" }),
      nintendoProduct({ nsuid: "7004", title: "Not On Sale", regular: 20, final: 20 }),
      nintendoProduct({ nsuid: "7005", title: "Bundle", regular: 40, final: 10, dlcType: "ROM Bundle", urlKey: null }),
    ]));
    assert.deepEqual(deals.map((d) => d.id), ["7001", "7005"]);
    assert.deepEqual(deals[0], {
      id: "7001", store: "Nintendo", title: "Dragon's Dogma: Dark Arisen",
      url: "https://www.nintendo.com/us/store/products/7001-switch/",
      imageUrl: "https://assets.nintendo.com/image/upload/ar_16:9,c_lpad,w_1240/b_white/f_auto/q_auto/store/software/switch/7001/hash",
      regularPriceUSD: "$29.99", salePriceUSD: "$4.99", discountPercent: 83, isFree: false,
      endsAt: "2026-11-30T07:59:59Z", platforms: ["Nintendo Switch"],
    });
    assert.equal(deals[1]!.url, "https://www.nintendo.com/us/store/sales-and-deals/", "falls back to the sales page");
  });

  it("throws a clear error if nintendo.com changes its page layout", () => {
    assert.throws(() => parseNintendoDealsPage("<html></html>"), /no longer contains product data/);
  });
});

describe("console fetchers", () => {
  let restore = () => {};
  afterEach(() => restore());

  it("Xbox: India prices with US prices matched by product id; works without the US page", async () => {
    let usUp = true;
    const mock = mockFetch([
      [(u) => u.includes("/en-IN/"), () => html(xboxPage([xboxProduct({ id: "9A", title: "Pumpkin Jack", msrp: 1999, price: 199.9, discount: 90 })]))],
      [(u) => u.includes("/en-US/"), () => (usUp ? html(xboxPage([xboxProduct({ id: "9A", title: "Pumpkin Jack", msrp: 29.99, price: 2.99, currency: "USD", discount: 90 })])) : html("down", 503))],
    ]);
    restore = mock.restore;
    const [deal] = await fetchXboxDeals();
    assert.equal(deal!.store, "Xbox");
    assert.equal(deal!.url, "https://www.xbox.com/en-IN/games/store/pumpkin-jack/9A");
    assert.equal(deal!.salePrice, "₹199.90");
    assert.equal(deal!.salePriceUSD, "$2.99");
    usUp = false;
    const [withoutUs] = await fetchXboxDeals();
    assert.equal(withoutUs!.salePriceUSD, undefined);
  });

  it("Xbox/Nintendo: fail loudly on HTTP errors", async () => {
    restore = mockFetch([[() => true, () => html("nope", 403)]]).restore;
    await assert.rejects(fetchXboxDeals(), /Xbox \(IN\) returned HTTP 403/);
    await assert.rejects(fetchNintendoDeals(), /Nintendo \(US\) returned HTTP 403/);
  });
});

describe("console dedupe + embeds", () => {
  const xbox = { id: "x", store: "Xbox" as const, title: "Hades", url: "https://www.xbox.com/x", discountPercent: 80, isFree: false };
  const nintendo = { ...xbox, id: "n", store: "Nintendo" as const, url: "https://www.nintendo.com/n" };
  const steam = { ...xbox, id: "s", store: "Steam" as const, url: "https://store.steampowered.com/app/1/" };

  it("same game on Xbox and Switch is posted for each platform; PC stays one key per game", () => {
    assert.equal(dedupeKey(xbox), "xbox:hades");
    assert.equal(dedupeKey(nintendo), "nintendo:hades");
    assert.equal(dedupeKey(steam), "hades");
    assert.equal(dedupeDeals([xbox, nintendo, steam]).length, 3);
  });

  it("console embeds show the platform row first, store colours, and a console header", () => {
    const embed = buildEmbed({ ...nintendo, platforms: ["Nintendo Switch"], salePriceUSD: "$4.99", regularPriceUSD: "$29.99" });
    assert.deepEqual(embed.fields.map((f) => f.name), ["🕹️ Platform", "🇺🇸 US", "⏳ Ends", "​"]);
    assert.equal(embed.color, 0xe60012);
    assert.equal(embed.author.name, "Nintendo eShop (US)");
    assert.match(embed.fields.at(-1)!.value, /View on Nintendo eShop/);
    assert.equal(buildEmbed(xbox).color, 0x107c10);

    const [message] = buildMessages([xbox, nintendo, { ...xbox, id: "x2", title: "Other", isFree: true, discountPercent: 100 }]);
    assert.match(message!.content!, /^## 🎮 New console deals/);
    assert.match(message!.content!, /🟩 Xbox \*\*2\*\*.*🟥 Nintendo \*\*1\*\*/);
    assert.match(buildMessages([steam])[0]!.content!, /^## 👻 New PC game deals/);
  });
});
