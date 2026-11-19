import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadSettings } from "../src/config.js";
import { isRepeat, selectNewDeals, toPostedRecord } from "../src/database/history.js";
import { collectDeals, dedupeDeals, qualifies, titleKey, type Deal } from "../src/services/deals.js";

export const deal = (overrides: Partial<Deal> = {}): Deal => ({
  id: "1", store: "Steam", title: "Game", url: "https://store.steampowered.com/app/1/",
  discountPercent: 75, isFree: false, ...overrides,
});

describe("qualifies", () => {
  it("keeps free games and discounts strictly above the threshold", () => {
    assert.equal(qualifies(deal({ isFree: true, discountPercent: 100 }), 60), true);
    assert.equal(qualifies(deal({ discountPercent: 61 }), 60), true);
    assert.equal(qualifies(deal({ discountPercent: 60 }), 60), false);
    assert.equal(qualifies(deal({ discountPercent: 50 }), 60), false);
  });
});

describe("titleKey / dedupeDeals", () => {
  it("treats trademark symbols, case and punctuation as the same game", () => {
    assert.equal(titleKey("DOOM™ Eternal"), titleKey("Doom Eternal"));
    assert.equal(titleKey("Tom & Jerry: The Game®"), titleKey("tom and jerry the game"));
    assert.notEqual(titleKey("Portal"), titleKey("Portal 2"));
  });

  it("keeps one entry per game, preferring free over discounted, and sorts free first", () => {
    const result = dedupeDeals([
      deal({ id: "a", title: "Alpha", discountPercent: 70 }),
      deal({ id: "s", store: "Steam", title: "Shared Game™", discountPercent: 80 }),
      deal({ id: "e", store: "Epic", title: "Shared Game", discountPercent: 100, isFree: true }),
      deal({ id: "a", title: "Alpha", discountPercent: 70 }),
      deal({ id: "z", title: "Zeta", discountPercent: 90 }),
    ]);
    assert.deepEqual(result.map((d) => `${d.store}:${d.id}`), ["Epic:e", "Steam:z", "Steam:a"]);
  });

  it("drops deals with an empty title", () => {
    assert.deepEqual(dedupeDeals([deal({ title: " ™ " })]), []);
  });
});

describe("collectDeals", () => {
  it("filters below-threshold deals and keeps working if one store fails", async () => {
    const result = await collectDeals([
      { store: "Steam", fetch: async () => [deal({ id: "1", title: "Good", discountPercent: 80 }), deal({ id: "2", title: "Meh", discountPercent: 55 })] },
      { store: "Epic", fetch: async () => { throw new Error("Epic (IN) returned HTTP 503"); } },
    ], 60);
    assert.deepEqual(result.deals.map((d) => d.title), ["Good"]);
    assert.deepEqual(result.failedStores, ["Epic: Epic (IN) returned HTTP 503"]);
  });

  it("throws only when every store fails", async () => {
    await assert.rejects(collectDeals([
      { store: "Steam", fetch: async () => { throw new Error("a"); } },
      { store: "Epic", fetch: async () => { throw new Error("b"); } },
    ], 60), /All stores failed/);
  });
});

describe("repeat policy", () => {
  const now = new Date("2026-11-19T00:00:00Z");
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

  it("never-posted deals are new", () => {
    assert.equal(isRepeat(deal(), undefined, now, 30), false);
  });

  it("blocks a re-post inside the cooldown, even from the other store or with a new price", () => {
    const record = toPostedRecord(deal({ store: "Steam", title: "Hades" }), daysAgo(3));
    assert.equal(isRepeat(deal({ store: "Epic", id: "x", title: "HADES™", discountPercent: 90 }), record, now, 30), true);
  });

  it("allows a re-post after the cooldown", () => {
    const record = toPostedRecord(deal(), daysAgo(31));
    assert.equal(isRepeat(deal(), record, now, 30), false);
  });

  it("allows a re-post when a discounted game becomes free, but not free → free", () => {
    const discounted = toPostedRecord(deal({ discountPercent: 75 }), daysAgo(1));
    assert.equal(isRepeat(deal({ isFree: true, discountPercent: 100 }), discounted, now, 30), false);
    const free = toPostedRecord(deal({ isFree: true, discountPercent: 100 }), daysAgo(1));
    assert.equal(isRepeat(deal({ isFree: true, discountPercent: 100 }), free, now, 30), true);
  });

  it("treats a corrupt postedAt as expired rather than blocking forever", () => {
    assert.equal(isRepeat(deal(), { ...toPostedRecord(deal(), now), postedAt: "garbage" }, now, 30), false);
  });

  it("selectNewDeals filters by title key", () => {
    const records = new Map([[titleKey("Old"), toPostedRecord(deal({ title: "Old" }), daysAgo(1))]]);
    const result = selectNewDeals([deal({ title: "Old" }), deal({ id: "2", title: "New" })], records, now, 30);
    assert.deepEqual(result.map((d) => d.title), ["New"]);
  });
});

describe("loadSettings", () => {
  it("uses sensible defaults", () => {
    const settings = loadSettings({});
    assert.equal(settings.minDiscountPercent, 60);
    assert.equal(settings.repostCooldownDays, 30);
    assert.equal(settings.maxPostsPerRun, 25);
    assert.equal(settings.webhookUrl, undefined);
    assert.equal(settings.tableName, undefined);
  });

  it("rejects invalid numbers instead of silently misbehaving", () => {
    assert.throws(() => loadSettings({ MIN_DISCOUNT_PERCENT: "abc" }), /Invalid setting/);
    assert.throws(() => loadSettings({ MAX_POSTS_PER_RUN: "0" }), /Invalid setting/);
  });
});
