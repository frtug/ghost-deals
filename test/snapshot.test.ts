import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { DocumentSender } from "../src/database/dynamodb.js";
import { DynamoSnapshotStore, FileSnapshotStore, liveDeals, MAX_SNAPSHOT_DEALS, mergeSnapshot } from "../src/database/snapshot.js";
import { applyFilters, filterDeals, parseFilters } from "../src/handlers/dealChecker.js";
import type { Deal } from "../src/services/deals.js";

const now = new Date("2026-12-17T12:00:00Z");
const deal = (id: string, store: Deal["store"], overrides: Partial<Deal> = {}): Deal =>
  ({ id, store, title: `Game ${id}`, url: `https://e.test/${id}`, discountPercent: 80, isFree: false, ...overrides });

describe("liveDeals", () => {
  it("drops deals whose end date has passed; keeps ones with no end date", () => {
    const deals = [
      deal("ended", "Steam", { endsAt: "2026-12-17T11:59:59Z" }),
      deal("live", "Steam", { endsAt: "2026-12-18T00:00:00Z" }),
      deal("open", "Xbox"),
    ];
    assert.deepEqual(liveDeals(deals, now).map((d) => d.id), ["live", "open"]);
  });
});

describe("mergeSnapshot", () => {
  it("keeps a failed store's still-live deals from the previous snapshot", () => {
    const previous = { updatedAt: "x", failedStores: [], deals: [
      deal("old-steam", "Steam"), deal("old-epic", "Epic"), deal("old-epic-ended", "Epic", { endsAt: "2026-12-01T00:00:00Z" }),
    ] };
    const merged = mergeSnapshot([deal("new-steam", "Steam")], ["Epic"], previous, now);
    assert.deepEqual(merged.map((d) => d.id), ["new-steam", "old-epic"]);
  });

  it("works with no previous snapshot and caps the size", () => {
    assert.deepEqual(mergeSnapshot([deal("a", "Steam")], ["Epic"], undefined, now).map((d) => d.id), ["a"]);
    const many = Array.from({ length: MAX_SNAPSHOT_DEALS + 50 }, (_, i) => deal(String(i), "Steam"));
    assert.equal(mergeSnapshot(many, [], undefined, now).length, MAX_SNAPSHOT_DEALS);
  });
});

describe("filterDeals", () => {
  const deals = [deal("s", "Steam"), deal("e", "Epic", { isFree: true }), deal("x", "Xbox"), deal("n", "Nintendo", { isFree: true })];
  it("filters and validates", () => {
    assert.deepEqual((filterDeals(deals, { store: " STEAM , nintendo" }) as Deal[]).map((d) => d.id), ["s", "n"]);
    assert.deepEqual((filterDeals(deals, { channel: "Console", free: "true" }) as Deal[]).map((d) => d.id), ["n"]);
    assert.equal((filterDeals(deals, {}) as Deal[]).length, 4);
    assert.match(filterDeals(deals, { store: "steam,psn" }) as string, /Unknown store/);
  });
});

describe("snapshot stores", () => {
  it("DynamoDB: round-trips under its own key and ignores a missing/garbage item", async () => {
    const items = new Map<string, any>();
    const fake: DocumentSender = {
      async send(command: any) {
        const name = command.constructor.name;
        if (name === "PutCommand") { items.set(command.input.Item.pk, command.input.Item); return {}; }
        if (name === "GetCommand") return { Item: items.get(command.input.Key.pk) };
        throw new Error(name);
      },
    };
    const store = new DynamoSnapshotStore("tbl", fake);
    assert.equal(await store.get(), undefined);
    await store.save({ updatedAt: now.toISOString(), deals: [deal("a", "Xbox")], failedStores: [] });
    assert.ok(items.has("DEALS_SNAPSHOT"));
    assert.equal(items.has("CURRENT_SNAPSHOT"), false, "does not touch the legacy migration item");
    assert.deepEqual((await store.get())!.deals.map((d) => d.id), ["a"]);
    items.set("DEALS_SNAPSHOT", { pk: "DEALS_SNAPSHOT", deals: "nope" });
    assert.equal(await store.get(), undefined);
  });

  it("file: round-trips, missing file is empty, corrupt file is an error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ggd-snap-"));
    try {
      const store = new FileSnapshotStore(join(dir, "nested", "snap.json"));
      assert.equal(await store.get(), undefined);
      await store.save({ updatedAt: now.toISOString(), deals: [deal("a", "Steam")], failedStores: ["Epic: down"] });
      assert.deepEqual(await store.get(), { updatedAt: now.toISOString(), deals: [deal("a", "Steam")], failedStores: ["Epic: down"] });
      await writeFile(join(dir, "bad.json"), "{");
      await assert.rejects(new FileSnapshotStore(join(dir, "bad.json")).get(), /Cannot read deals snapshot/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("parseFilters / applyFilters", () => {
  const deals = [
    deal("s", "Steam"), deal("e", "Epic", { isFree: true }),
    deal("x", "Xbox"), deal("n", "Nintendo", { isFree: true }),
  ];
  const ids = (query: Record<string, string>) => {
    const filters = parseFilters(query);
    if (typeof filters === "string") throw new Error(filters);
    return applyFilters(deals, filters).map((d) => d.id);
  };

  it("tags every deal as pc or console", () => {
    const tagged = applyFilters(deals, {});
    assert.deepEqual(tagged.map((d) => [d.id, d.type]), [["s", "pc"], ["e", "pc"], ["x", "console"], ["n", "console"]]);
  });

  it("type=pc / type=console split the list; channel still works as an alias", () => {
    assert.deepEqual(ids({ type: "pc" }), ["s", "e"]);
    assert.deepEqual(ids({ type: "CONSOLE" }), ["x", "n"]);
    assert.deepEqual(ids({ channel: "console" }), ["x", "n"]);
    assert.deepEqual(ids({ type: "pc", channel: "pc" }), ["s", "e"]);
  });

  it("combines type, store and free", () => {
    assert.deepEqual(ids({ type: "pc", store: "steam" }), ["s"]);
    assert.deepEqual(ids({ type: "console", store: "Xbox" }), ["x"]);
    assert.deepEqual(ids({ type: "console", store: "xbox,nintendo", free: "true" }), ["n"]);
    assert.deepEqual(ids({ free: "FALSE" }), ["s", "x"]);
    assert.deepEqual(ids({}), ["s", "e", "x", "n"]);
  });

  it("rejects anything that would silently return the wrong list", () => {
    assert.match(parseFilters({ type: "mobile" }) as string, /type must be "pc" or "console"/);
    assert.match(parseFilters({ type: "pc", channel: "console" }) as string, /disagree/);
    assert.match(parseFilters({ type: "pc", store: "Xbox" }) as string, /Xbox is a console store/);
    assert.match(parseFilters({ type: "console", store: "Steam,Xbox" }) as string, /Steam is a pc store/);
    assert.match(parseFilters({ store: "" }) as string, /Unknown store/);
    assert.match(parseFilters({ store: "PlayStation" }) as string, /Unknown store/);
    assert.match(parseFilters({ typ: "pc" }) as string, /Unknown parameter "typ"/);
    assert.match(parseFilters({ free: "yes" }) as string, /free must be/);
  });

  it("filterDeals returns tagged deals or the error", () => {
    assert.equal((filterDeals(deals, { type: "pc" }) as Array<{ type: string }>).every((d) => d.type === "pc"), true);
    assert.equal(typeof filterDeals(deals, { type: "x" }), "string");
  });
});
