import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { DynamoHistoryStore, type DocumentSender } from "../src/database/dynamodb.js";
import { toPostedRecord } from "../src/database/history.js";
import { FileHistoryStore } from "../src/database/localStore.js";
import type { Deal } from "../src/services/deals.js";

const now = new Date("2026-11-19T00:00:00Z");
const deal = (id: string, title: string, store: Deal["store"] = "Steam"): Deal =>
  ({ id, store, title, url: `https://e.test/${id}`, discountPercent: 80, isFree: false });

/** In-memory imitation of the DynamoDB DocumentClient for the three commands we use. */
class FakeDynamo implements DocumentSender {
  items = new Map<string, Record<string, any>>();
  unprocessedOnce = true;
  calls: string[] = [];
  async send(command: any): Promise<any> {
    const name = command.constructor.name as string;
    this.calls.push(name);
    const input = command.input;
    if (name === "PutCommand") { this.items.set(input.Item.pk, input.Item); return {}; }
    if (name === "GetCommand") return { Item: this.items.get(input.Key.pk) };
    if (name === "BatchGetCommand") {
      const [table, request] = Object.entries(input.RequestItems as Record<string, { Keys: Array<{ pk: string }> }>)[0]!;
      let keys = request.Keys;
      let unprocessed: Record<string, unknown> | undefined;
      if (this.unprocessedOnce && keys.length > 1) {
        // Simulate DynamoDB throttling: hand back the last key as unprocessed once.
        this.unprocessedOnce = false;
        unprocessed = { [table]: { ...request, Keys: keys.slice(-1) } };
        keys = keys.slice(0, -1);
      }
      return { Responses: { [table]: keys.map((k) => this.items.get(k.pk)).filter(Boolean) }, UnprocessedKeys: unprocessed };
    }
    throw new Error(`Unexpected command ${name}`);
  }
}

describe("DynamoHistoryStore", () => {
  it("round-trips records, sets a TTL and retries unprocessed keys", async () => {
    const fake = new FakeDynamo();
    const store = new DynamoHistoryStore("tbl", 60, fake);
    await store.saveRecords([toPostedRecord(deal("1", "Alpha"), now), toPostedRecord(deal("2", "Beta"), now)]);
    const saved = fake.items.get("POSTED#alpha")!;
    assert.equal(saved.ttl, Math.floor(now.getTime() / 1000) + 60 * 86_400);

    const records = await store.getRecords([deal("1", "Alpha"), deal("2", "Beta"), deal("3", "Gamma")]);
    assert.deepEqual([...records.keys()].sort(), ["alpha", "beta"]);
    assert.equal(records.get("alpha")!.postedAt, now.toISOString());
    assert.equal("ttl" in records.get("alpha")!, false);
    assert.equal(fake.calls.filter((c) => c === "BatchGetCommand").length, 2, "unprocessed keys were retried");
  });

  it("migrates the old CURRENT_SNAPSHOT so upgrading does not re-post everything", async () => {
    const fake = new FakeDynamo();
    fake.items.set("CURRENT_SNAPSHOT", { pk: "CURRENT_SNAPSHOT", updatedAt: "2026-11-18T00:00:00.000Z", deals: [
      { ...deal("10", "Old Deal"), isFree: false }, { ...deal("e1", "Old Free", "Epic"), isFree: true, discountPercent: 100 },
    ] });
    const store = new DynamoHistoryStore("tbl", 60, fake);
    const records = await store.getRecords([deal("10", "Old Deal"), deal("e1", "Old Free", "Epic"), deal("99", "Brand New")]);
    assert.deepEqual([...records.keys()].sort(), ["old deal", "old free"]);
    assert.equal(records.get("old free")!.isFree, true);
    assert.equal(records.get("old deal")!.postedAt, "2026-11-18T00:00:00.000Z");
    assert.ok(fake.items.has("POSTED#old deal"), "migrated records are persisted");
  });

  it("handles more than 100 deals (BatchGet limit)", async () => {
    const fake = new FakeDynamo();
    fake.unprocessedOnce = false;
    const store = new DynamoHistoryStore("tbl", 60, fake);
    const deals = Array.from({ length: 150 }, (_, i) => deal(String(i), `Game ${i}`));
    await store.saveRecords(deals.map((d) => toPostedRecord(d, now)));
    assert.equal((await store.getRecords(deals)).size, 150);
  });
});

describe("FileHistoryStore", () => {
  let dir = "";
  after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

  it("persists records atomically and merges with existing ones", async () => {
    dir = await mkdtemp(join(tmpdir(), "ggd-"));
    const path = join(dir, "nested", "posted.json");
    const store = new FileHistoryStore(path);
    assert.equal((await store.getRecords([deal("1", "Alpha")])).size, 0, "missing file = empty history");
    await store.saveRecords([toPostedRecord(deal("1", "Alpha"), now)]);
    await store.saveRecords([toPostedRecord(deal("2", "Beta"), now)]);
    const records = await new FileHistoryStore(path).getRecords([deal("1", "Alpha"), deal("2", "Beta")]);
    assert.equal(records.size, 2);
    assert.ok(JSON.parse(await readFile(path, "utf8")).alpha);
  });

  it("treats a legacy array snapshot as empty history and reports corrupt files", async () => {
    const legacy = join(dir, "legacy.json");
    await writeFile(legacy, "[]");
    assert.equal((await new FileHistoryStore(legacy).getRecords([deal("1", "A")])).size, 0);
    const corrupt = join(dir, "corrupt.json");
    await writeFile(corrupt, "{not json");
    await assert.rejects(new FileHistoryStore(corrupt).getRecords([deal("1", "A")]), /Cannot read posted history/);
  });
});
