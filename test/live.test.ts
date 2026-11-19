/**
 * Smoke test against the REAL Steam, Epic, Xbox and Nintendo pages (no Discord). Skipped unless LIVE_TESTS=1:
 *   npm run test:live
 * Use it to catch store API/HTML changes before they break the Lambda.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchEpicDeals } from "../src/collectors/epic.js";
import { fetchNintendoDeals } from "../src/collectors/nintendo.js";
import { fetchSteamDeals } from "../src/collectors/steam.js";
import { fetchXboxDeals } from "../src/collectors/xbox.js";
import type { Deal } from "../src/services/deals.js";

const live = process.env.LIVE_TESTS === "1";

function assertDealShape(deal: Deal) {
  assert.ok(deal.id && deal.title.trim(), `bad id/title: ${JSON.stringify(deal)}`);
  assert.match(deal.url, /^https:\/\//);
  assert.ok(deal.discountPercent > 0 && deal.discountPercent <= 100, `bad discount ${deal.discountPercent} for ${deal.title}`);
  assert.equal(deal.isFree, deal.discountPercent === 100);
}

describe("live store APIs", { skip: !live && "set LIVE_TESTS=1 to run" }, () => {
  it("Steam search still parses into discounted games", async () => {
    const deals = await fetchSteamDeals();
    assert.ok(deals.length >= 10, `expected plenty of Steam specials, got ${deals.length}`);
    deals.forEach(assertDealShape);
    assert.ok(deals.some((d) => d.discountPercent > 60), "expected at least one >60% Steam deal");
    assert.ok(deals.some((d) => d.salePriceUSD), "expected USD prices to be matched");
  });

  it("Epic promotions feed still parses", async () => {
    const deals = await fetchEpicDeals();
    deals.forEach(assertDealShape);
    // Epic almost always has a weekly freebie, but don't fail the build on a gap week.
    if (!deals.some((d) => d.isFree)) console.warn("No Epic free game is live right now.");
  });

  it("Xbox sales page still parses (India prices + US prices)", async () => {
    const deals = await fetchXboxDeals();
    assert.ok(deals.length >= 5, `expected Xbox deals, got ${deals.length}`);
    deals.forEach(assertDealShape);
    assert.ok(deals.every((d) => d.salePrice?.startsWith("₹") || d.salePrice === "Free"), "expected INR prices");
    assert.ok(deals.some((d) => d.salePriceUSD), "expected USD prices to be matched");
    assert.ok(deals.every((d) => d.platforms?.length), "expected platforms");
  });

  it("Nintendo deals page still parses", async () => {
    const deals = await fetchNintendoDeals();
    assert.ok(deals.length >= 10, `expected Nintendo deals, got ${deals.length}`);
    deals.forEach(assertDealShape);
    assert.ok(deals.every((d) => d.salePriceUSD), "expected USD prices");
  });
});
