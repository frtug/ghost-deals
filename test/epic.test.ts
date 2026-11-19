import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseEpicDeals } from "../src/collectors/epic.js";
import { epicElement, epicPayload } from "./helpers.js";

const now = new Date("2026-11-19T12:00:00Z");
const active = [{ startDate: "2026-11-12T16:00:00.000Z", endDate: "2026-11-26T16:00:00.000Z" }];

describe("parseEpicDeals", () => {
  it("returns the current free giveaway with correct prices, link and wide image", () => {
    const [deal, ...rest] = parseEpicDeals(epicPayload([
      epicElement({ id: "k1", title: "Knightica", original: 53900, final: 0, fmtOriginal: "₹539.00", fmtFinal: "0", slug: "knightica-3be45c", offers: active }),
    ]), epicPayload([
      epicElement({ id: "k1", title: "Knightica", original: 1499, final: 0, fmtOriginal: "$14.99", fmtFinal: "0", offers: active }),
    ]), now);
    assert.equal(rest.length, 0);
    assert.deepEqual(deal, {
      id: "k1", store: "Epic", title: "Knightica",
      url: "https://store.epicgames.com/p/knightica-3be45c",
      imageUrl: "https://cdn.example.invalid/k1-wide.jpg",
      regularPrice: "₹539.00", salePrice: "Free", regularPriceUSD: "$14.99", salePriceUSD: "Free",
      discountPercent: 100, isFree: true, endsAt: "2026-11-26T16:00:00.000Z",
    });
  });

  it("computes the discount PERCENT (Epic's own `discount` field is a money amount)", () => {
    const [deal] = parseEpicDeals(epicPayload([
      epicElement({ id: "d", title: "Discounted", original: 100000, final: 25000, fmtOriginal: "₹1,000.00", fmtFinal: "₹250.00", offers: active }),
    ]), undefined, now);
    assert.equal(deal!.discountPercent, 75);
    assert.equal(deal!.isFree, false);
    assert.equal(deal!.salePrice, "₹250.00");
  });

  it("ignores upcoming, expired, no-promo, always-free and mystery entries", () => {
    const deals = parseEpicDeals(epicPayload([
      epicElement({ id: "u", title: "Next Week", original: 50000, final: 50000, fmtOriginal: "₹500", fmtFinal: "₹500", upcoming: [{ startDate: "2026-11-26T16:00:00Z", endDate: "2026-12-03T16:00:00Z" }] }),
      epicElement({ id: "e", title: "Expired", original: 50000, final: 0, fmtOriginal: "₹500", fmtFinal: "0", offers: [{ startDate: "2026-11-01T00:00:00Z", endDate: "2026-11-08T00:00:00Z" }] }),
      epicElement({ id: "n", title: "Full Price", original: 50000, final: 50000, fmtOriginal: "₹500", fmtFinal: "₹500" }),
      epicElement({ id: "f", title: "Free To Play", original: 0, final: 0, fmtOriginal: "0", fmtFinal: "0", offers: active }),
      epicElement({ id: "m", title: "Mystery Game 3", original: 50000, final: 0, fmtOriginal: "₹500", fmtFinal: "0", offers: active }),
      { title: "No id" },
    ]), undefined, now);
    assert.deepEqual(deals, []);
  });

  it("survives an empty or malformed payload", () => {
    assert.deepEqual(parseEpicDeals({}, undefined, now), []);
    assert.deepEqual(parseEpicDeals(epicPayload([]), {}, now), []);
  });
});
