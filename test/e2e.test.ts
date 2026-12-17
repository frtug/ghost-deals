/**
 * End-to-end: the real handler/runDealCheck code, with only the network (Steam, Epic, Discord)
 * replaced by a fake. History goes through the real FileHistoryStore in a temp directory.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { loadSettings, type Settings } from "../src/config.js";
import { FileHistoryStore } from "../src/database/localStore.js";
import { FileSnapshotStore } from "../src/database/snapshot.js";
import { handler, runDealCheck } from "../src/handlers/dealChecker.js";
import type { DiscordMessage } from "../src/services/discord.js";
import {
  epicElement, epicPayload, html, json, mockFetch, nintendoPage, nintendoProduct, steamRow, steamSearchPayload, xboxPage, xboxProduct,
  type RecordedRequest,
} from "./helpers.js";

const WEBHOOK = "https://discord.test/api/webhooks/123/abc";
const CONSOLE_WEBHOOK = "https://discord.test/api/webhooks/456/console";
const NOW = new Date("2026-11-19T12:00:00Z");
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** xbox.com writes dates as "MM/DD/YYYY HH:mm:ss" (UTC). */
const xboxDate = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getUTCMonth() + 1)}/${two(d.getUTCDate())}/${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
};

/**
 * A mutable fake internet the tests can change between runs. Offer dates are relative to `base`
 * (Epic's freebie runs until base + 7 days 4 hours), so tests using the real clock never go stale.
 */
function createWorld(base = NOW) {
  const t = base.getTime();
  const ACTIVE = [{ startDate: iso(t - 7 * DAY), endDate: iso(t + 7 * DAY + 4 * 3_600_000) }];
  return {
    steamSpecials: [
      steamRow({ appId: 100, title: "Mega Sale RPG", discount: 85, finalCents: 52400, original: "₹3,499.00", final: "₹524.00" }),
      steamRow({ appId: 101, title: "Shared Indie™", discount: 70, finalCents: 15000, original: "₹500.00", final: "₹150.00" }),
      steamRow({ appId: 102, title: "Exactly Sixty", discount: 60, finalCents: 40000, original: "₹1,000.00", final: "₹400.00" }),
      steamRow({ appId: 103, title: "Small Sale", discount: 25, finalCents: 75000, original: "₹1,000.00", final: "₹750.00" }),
    ],
    steamFree: [steamRow({ appId: 200, title: "Steam Giveaway", discount: 100, finalCents: 0, original: "₹299.00", final: "Free" })],
    epic: [
      epicElement({ id: "e1", title: "Epic Freebie", original: 53900, final: 0, fmtOriginal: "₹539.00", fmtFinal: "0", slug: "epic-freebie", offers: ACTIVE }),
      epicElement({ id: "e2", title: "Shared Indie", original: 50000, final: 0, fmtOriginal: "₹500.00", fmtFinal: "0", slug: "shared-indie", offers: ACTIVE }),
      epicElement({ id: "e3", title: "Coming Soon", original: 50000, final: 50000, fmtOriginal: "₹500.00", fmtFinal: "₹500.00" }),
    ] as unknown[],
    xbox: [
      xboxProduct({ id: "9XB1", title: "Shared Indie", msrp: 1000, price: 100, discount: 90, end: xboxDate(t + 5 * DAY) }),
      xboxProduct({ id: "9XB2", title: "Xbox Only Hit", msrp: 4000, price: 1000, discount: 75, end: xboxDate(t + 5 * DAY) }),
      xboxProduct({ id: "9XB3", title: "Meh Xbox Sale", msrp: 1000, price: 500, discount: 50, end: xboxDate(t + 5 * DAY) }),
    ],
    nintendo: [
      nintendoProduct({ nsuid: "7001", title: "Shared Indie", regular: 20, final: 4, end: iso(t + 11 * DAY) }),
      nintendoProduct({ nsuid: "7002", title: "Switch DLC", regular: 10, final: 1, dlcType: "Individual", end: iso(t + 11 * DAY) }),
    ],
    steamStatus: 200,
    epicStatus: 200,
    xboxStatus: 200,
    nintendoStatus: 200,
    discord: (_request: RecordedRequest): Response => new Response(null, { status: 204 }),
    consoleDiscord: (_request: RecordedRequest): Response => new Response(null, { status: 204 }),
  };
}

function install(world: ReturnType<typeof createWorld>) {
  return mockFetch([
    [(u) => u === WEBHOOK, (r) => world.discord(r)],
    [(u) => u === CONSOLE_WEBHOOK, (r) => world.consoleDiscord(r)],
    [(u) => u.includes("xbox.com/"), (r) => (world.xboxStatus !== 200 ? html("err", world.xboxStatus)
      : html(xboxPage(r.url.includes("/en-US/") ? [] : world.xbox)))],
    [(u) => u.includes("nintendo.com/"), () => (world.nintendoStatus !== 200 ? html("err", world.nintendoStatus) : html(nintendoPage(world.nintendo)))],
    [(u) => u.includes("store.steampowered.com/search/results"), (r) => {
      if (world.steamStatus !== 200) return new Response("err", { status: world.steamStatus });
      if (r.url.includes("cc=us")) return json(steamSearchPayload([]));
      return json(steamSearchPayload(r.url.includes("maxprice=free") ? world.steamFree : world.steamSpecials));
    }],
    [(u) => u.includes("featuredcategories"), () => json({ specials: { items: [] } })],
    [(u) => u.includes("epicgames.com/freeGamesPromotions"), () =>
      (world.epicStatus === 200 ? json(epicPayload(world.epic)) : new Response("err", { status: world.epicStatus }))],
  ]);
}

const posts = (requests: RecordedRequest[], webhook = WEBHOOK) =>
  requests.filter((r) => r.url === webhook).map((r) => r.body as DiscordMessage);
const postedTitles = (requests: RecordedRequest[], webhook = WEBHOOK) =>
  posts(requests, webhook).flatMap((m) => m.embeds.map((e) => `${e.title}${webhook === CONSOLE_WEBHOOK ? ` @${e.author.name.split(" ")[0]}` : ""}`));

describe("end-to-end deal run", () => {
  let dir: string;
  let settings: Settings;
  let world: ReturnType<typeof createWorld>;
  let mock: ReturnType<typeof mockFetch>;
  const run = (now = NOW) => runDealCheck({ notify: true, settings, now, store: new FileHistoryStore(settings.historyFile) });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ggd-e2e-"));
    settings = { ...loadSettings({}), webhookUrl: WEBHOOK, historyFile: join(dir, "posted.json"), snapshotFile: join(dir, "snapshot.json") };
    world = createWorld();
    mock = install(world);
  });
  afterEach(async () => {
    mock.restore();
    await rm(dir, { recursive: true, force: true });
  });

  it("posts free games and >60% deals once, free first, with a cross-store duplicate collapsed", async () => {
    const summary = await run();
    const titles = postedTitles(mock.requests);
    assert.deepEqual(titles, ["Epic Freebie", "Shared Indie", "Steam Giveaway", "Mega Sale RPG"]);
    assert.equal(summary.posted, 4);
    assert.deepEqual(summary.failedStores, []);
    const shared = posts(mock.requests)[0]!.embeds.find((e) => e.title === "Shared Indie")!;
    assert.equal(shared.author.name, "Epic Games Store", "the free Epic copy beats the 70% Steam copy");
    assert.ok(!titles.includes("Exactly Sixty") && !titles.includes("Small Sale") && !titles.includes("Coming Soon"));
  });

  it("never repeats a game on later runs", async () => {
    await run();
    const before = mock.requests.length;
    const second = await run(new Date(NOW.getTime() + 12 * 3_600_000));
    const third = await run(new Date(NOW.getTime() + 24 * 3_600_000));
    assert.equal(second.posted + third.posted, 0);
    assert.equal(posts(mock.requests.slice(before)).length, 0, "no Discord call at all when nothing is new");
  });

  it("posts only the genuinely new game when the stores change", async () => {
    await run();
    world.steamSpecials.push(steamRow({ appId: 300, title: "Fresh Deal", discount: 90, finalCents: 100, original: "₹10.00", final: "₹1.00" }));
    const before = mock.requests.length;
    await run(new Date(NOW.getTime() + 12 * 3_600_000));
    assert.deepEqual(postedTitles(mock.requests.slice(before)), ["Fresh Deal"]);
  });

  it("re-posts a game that drops from a discount to free, then never again", async () => {
    await run();
    world.steamSpecials[0] = steamRow({ appId: 100, title: "Mega Sale RPG", discount: 100, finalCents: 0, original: "₹3,499.00", final: "Free" });
    let before = mock.requests.length;
    await run(new Date(NOW.getTime() + 12 * 3_600_000));
    assert.deepEqual(postedTitles(mock.requests.slice(before)), ["Mega Sale RPG"]);
    before = mock.requests.length;
    await run(new Date(NOW.getTime() + 24 * 3_600_000));
    assert.deepEqual(postedTitles(mock.requests.slice(before)), []);
  });

  it("allows a game again only after the cooldown", async () => {
    await run();
    const before = mock.requests.length;
    await run(new Date(NOW.getTime() + 31 * 86_400_000));
    // By then the Epic offers (ending Nov 26) have expired, so only the Steam games are still live.
    assert.deepEqual(postedTitles(mock.requests.slice(before)), ["Steam Giveaway", "Mega Sale RPG", "Shared Indie™"]);
  });

  it("keeps posting from Steam when Epic is down", async () => {
    world.epicStatus = 503;
    const summary = await run();
    assert.deepEqual(postedTitles(mock.requests), ["Steam Giveaway", "Mega Sale RPG", "Shared Indie™"]);
    assert.match(summary.failedStores[0]!, /^Epic: Epic \(IN\) returned HTTP 503/);
  });

  it("fails loudly (so Lambda reports an error) when every store is down, and posts nothing", async () => {
    world.epicStatus = 500;
    world.steamStatus = 500;
    world.xboxStatus = 500;
    world.nintendoStatus = 500;
    await assert.rejects(run(), /All stores failed/);
    assert.equal(posts(mock.requests).length, 0);
  });

  it("does not lose or duplicate deals when Discord fails mid-run", async () => {
    // 12 qualifying deals → 2 messages. Discord accepts the first and rejects the second.
    world.steamSpecials = Array.from({ length: 12 }, (_, i) =>
      steamRow({ appId: 400 + i, title: `Batch Game ${String(i).padStart(2, "0")}`, discount: 90, finalCents: 100, original: "₹10.00", final: "₹1.00" }));
    world.steamFree = [];
    world.epic = [];
    let calls = 0;
    world.discord = () => (++calls === 2 ? new Response("bad", { status: 400 }) : new Response(null, { status: 204 }));
    await assert.rejects(run(), /HTTP 400/);
    const firstBatch = postedTitles(mock.requests).slice(0, 10);

    world.discord = () => new Response(null, { status: 204 });
    const before = mock.requests.length;
    await run(new Date(NOW.getTime() + 3_600_000));
    const retried = postedTitles(mock.requests.slice(before));
    assert.equal(retried.length, 2, "only the 2 that never reached Discord are sent");
    assert.ok(retried.every((t) => !firstBatch.includes(t)));
  });

  it("caps posts per run and carries the rest to the next run", async () => {
    settings.maxPostsPerRun = 2;
    const first = await run();
    assert.equal(first.posted, 2);
    assert.equal(first.deferred, 2);
    const second = await run(new Date(NOW.getTime() + 3_600_000));
    assert.equal(second.posted, 2);
    assert.equal(new Set(postedTitles(mock.requests)).size, 4);
  });

  it("without any webhook: still refreshes the saved deal list, but posts and records nothing", async () => {
    settings.webhookUrl = undefined;
    const summary = await run();
    assert.equal(summary.found, 7, "4 PC + 3 console deals");
    assert.equal(posts(mock.requests).length, 0);
    assert.equal((await new FileSnapshotStore(settings.snapshotFile).get())!.deals.length, 7);
    settings.webhookUrl = WEBHOOK;
    assert.equal((await run()).posted, 4, "deals still go out once a webhook is configured");
  });

  it("PC-only setup posts only PC deals (console deals are still saved for the website)", async () => {
    const summary = await run();
    assert.equal(summary.channels.console, undefined);
    assert.equal(posts(mock.requests, CONSOLE_WEBHOOK).length, 0);
    const saved = await new FileSnapshotStore(settings.snapshotFile).get();
    assert.deepEqual([...new Set(saved!.deals.map((d) => d.store))].sort(), ["Epic", "Nintendo", "Steam", "Xbox"]);
  });

  it("every Discord payload is valid and mention-safe", async () => {
    await run();
    for (const message of posts(mock.requests)) {
      assert.equal(message.username, "Ghost Game Deals");
      assert.deepEqual(message.allowed_mentions, { parse: [] });
      assert.ok(message.embeds.length >= 1 && message.embeds.length <= 10);
      for (const embed of message.embeds) {
        assert.match(embed.url, /^https:\/\/store\.(steampowered|epicgames)\.com\//);
        assert.ok(embed.image?.url.startsWith("https://"));
      }
    }
  });
});

describe("end-to-end: separate PC and console channels", () => {
  let dir: string;
  let settings: Settings;
  let world: ReturnType<typeof createWorld>;
  let mock: ReturnType<typeof mockFetch>;
  const run = (now = NOW) => runDealCheck({ notify: true, settings, now, store: new FileHistoryStore(settings.historyFile) });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ggd-console-"));
    settings = { ...loadSettings({}), webhookUrl: WEBHOOK, consoleWebhookUrl: CONSOLE_WEBHOOK, historyFile: join(dir, "posted.json"), snapshotFile: join(dir, "snapshot.json") };
    world = createWorld();
    mock = install(world);
  });
  afterEach(async () => {
    mock.restore();
    await rm(dir, { recursive: true, force: true });
  });

  it("routes console deals to the console webhook and PC deals to the PC webhook, never mixed", async () => {
    const summary = await run();
    assert.deepEqual(postedTitles(mock.requests), ["Epic Freebie", "Shared Indie", "Steam Giveaway", "Mega Sale RPG"]);
    // Same game on Xbox and Switch → one post per platform; 50% Xbox sale and Switch DLC are filtered out.
    assert.deepEqual(postedTitles(mock.requests, CONSOLE_WEBHOOK), ["Shared Indie @Xbox", "Shared Indie @Nintendo", "Xbox Only Hit @Xbox"]);
    assert.match(posts(mock.requests, CONSOLE_WEBHOOK)[0]!.content!, /New console deals/);
    assert.match(posts(mock.requests)[0]!.content!, /New PC game deals/);
    assert.deepEqual(summary.channels.pc, { found: 4, newDeals: 4, posted: 4, deferred: 0 });
    assert.deepEqual(summary.channels.console, { found: 3, newDeals: 3, posted: 3, deferred: 0 });
    assert.equal(summary.posted, 7);
  });

  it("never repeats console deals on later runs", async () => {
    await run();
    const before = mock.requests.length;
    const second = await run(new Date(NOW.getTime() + 12 * 3_600_000));
    assert.equal(second.posted, 0);
    assert.equal(posts(mock.requests.slice(before), CONSOLE_WEBHOOK).length, 0);
  });

  it("a broken console webhook does not block PC posts, and only console deals are retried next run", async () => {
    world.consoleDiscord = () => new Response("Unknown Webhook", { status: 404 });
    await assert.rejects(run(), /Discord posting failed — console: .*HTTP 404/);
    assert.equal(postedTitles(mock.requests).length, 4, "PC channel still posted");

    world.consoleDiscord = () => new Response(null, { status: 204 });
    const before = mock.requests.length;
    const retry = await run(new Date(NOW.getTime() + 3_600_000));
    assert.equal(postedTitles(mock.requests.slice(before)).length, 0, "PC deals are not repeated");
    assert.equal(postedTitles(mock.requests.slice(before), CONSOLE_WEBHOOK).length, 3);
    assert.equal(retry.channels.console!.posted, 3);
  });

  it("keeps going when one console store is down", async () => {
    world.nintendoStatus = 500;
    const summary = await run();
    assert.deepEqual(postedTitles(mock.requests, CONSOLE_WEBHOOK), ["Shared Indie @Xbox", "Xbox Only Hit @Xbox"]);
    assert.match(summary.failedStores.join(), /Nintendo: Nintendo \(US\) returned HTTP 500/);
  });

  it("console-only setup posts only console deals", async () => {
    settings.webhookUrl = undefined;
    const summary = await run();
    assert.equal(summary.channels.pc, undefined);
    assert.equal(summary.channels.console!.posted, 3);
    assert.equal(posts(mock.requests).length, 0);
  });

  it("caps posts per channel independently", async () => {
    settings.maxPostsPerRun = 1;
    const summary = await run();
    assert.equal(summary.channels.pc!.posted, 1);
    assert.equal(summary.channels.console!.posted, 1);
    assert.equal(summary.deferred, 3 + 2);
  });
});

describe("Lambda handler", () => {
  let mock: ReturnType<typeof mockFetch>;
  let dir: string;
  const savedEnv = { ...process.env };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ggd-lambda-"));
    process.env = {
      ...savedEnv, DISCORD_WEBHOOK_URL: WEBHOOK, DISCORD_CONSOLE_WEBHOOK_URL: CONSOLE_WEBHOOK,
      DEALS_FILE: join(dir, "posted.json"), DEALS_SNAPSHOT_FILE: join(dir, "snapshot.json"), DEALS_TABLE_NAME: "",
    };
    mock = install(createWorld(new Date()));
  });
  afterEach(async () => {
    mock.restore();
    process.env = savedEnv;
    await rm(dir, { recursive: true, force: true });
  });

  type Http = { statusCode: number; headers: Record<string, string>; body: string };
  const get = async (query?: Record<string, string>) => {
    const response = await handler({ requestContext: { http: { method: "GET" } }, rawPath: "/deals", queryStringParameters: query }) as Http;
    return { ...response, json: JSON.parse(response.body) };
  };
  const storeCalls = () => mock.requests.filter((r) => !r.url.startsWith("https://discord.test/")).length;

  it("GET /deals before any scheduled run: checks the stores once, saves the list, never posts to Discord", async () => {
    const response = await get();
    assert.equal(response.statusCode, 200);
    assert.equal(response.json.count, 7, "4 PC + 3 console deals");
    assert.equal(response.json.deals.length, 7);
    assert.equal(response.headers["cache-control"], "public, max-age=300");
    assert.equal(posts(mock.requests).length + posts(mock.requests, CONSOLE_WEBHOOK).length, 0);

    const callsAfterFirst = storeCalls();
    await get();
    await get();
    assert.equal(storeCalls(), callsAfterFirst, "later requests are served from the saved list");
  });

  it("GET /deals serves what the scheduled run saved, without touching the stores", async () => {
    await handler({});
    const before = storeCalls();
    const response = await get();
    assert.equal(response.statusCode, 200);
    assert.equal(response.json.count, 7);
    assert.ok(Date.parse(response.json.updatedAt) > 0);
    assert.equal(storeCalls(), before);
  });

  it("GET /deals filters by store, channel and free", async () => {
    await handler({});
    const titles = (body: { deals: Array<{ store: string; title: string }> }) => body.deals.map((d) => `${d.store}:${d.title}`);
    assert.deepEqual(titles((await get({ store: "xbox" })).json), ["Xbox:Shared Indie", "Xbox:Xbox Only Hit"]);
    assert.deepEqual(titles((await get({ store: "Steam,Epic", free: "true" })).json), ["Epic:Epic Freebie", "Epic:Shared Indie", "Steam:Steam Giveaway"]);
    assert.equal((await get({ channel: "console" })).json.count, 3);
    assert.equal((await get({ channel: "pc", free: "false" })).json.count, 1);
  });

  it("GET /deals tags each deal pc/console and splits the list with ?type=", async () => {
    await handler({});
    const all = (await get()).json;
    assert.ok(all.deals.every((d: { store: string; type: string }) => d.type === (["Steam", "Epic"].includes(d.store) ? "pc" : "console")));
    assert.deepEqual(all.counts, { total: 7, pc: 4, console: 3, free: 3, byStore: { Steam: 2, Epic: 2, Xbox: 2, Nintendo: 1 } });

    const pc = (await get({ type: "pc" })).json;
    assert.deepEqual(pc.filters, { type: "pc" });
    assert.deepEqual(pc.deals.map((d: { store: string }) => d.store).sort(), ["Epic", "Epic", "Steam", "Steam"]);

    const xbox = (await get({ type: "console", store: "Xbox" })).json;
    assert.deepEqual(xbox.deals.map((d: { title: string }) => d.title), ["Shared Indie", "Xbox Only Hit"]);
    assert.deepEqual(xbox.counts.byStore, { Steam: 0, Epic: 0, Xbox: 2, Nintendo: 0 });

    const steamOnly = (await get({ type: "pc", store: "steam" })).json;
    assert.deepEqual(steamOnly.deals.map((d: { title: string }) => d.title), ["Steam Giveaway", "Mega Sale RPG"]);
  });

  it("GET /deals rejects impossible or misspelled filters", async () => {
    const mismatch = await get({ type: "pc", store: "Xbox" });
    assert.equal(mismatch.statusCode, 400);
    assert.match(mismatch.json.message, /Xbox is a console store/);
    assert.equal((await get({ tpye: "pc" })).statusCode, 400);
  });

  it("GET /deals rejects bad filters with HTTP 400", async () => {
    assert.equal((await get({ store: "Playstation" })).statusCode, 400);
    assert.match((await get({ channel: "mobile" })).json.message, /pc.*console/);
    assert.equal((await get({ free: "yes" })).statusCode, 400);
  });

  it("GET /deals returns a generic 503 (no internals) when nothing is saved and every store is down", async () => {
    mock.restore();
    mock = mockFetch([[() => true, () => new Response("x", { status: 502 })]]);
    const response = await get();
    assert.equal(response.statusCode, 503);
    assert.equal(response.json.message, "Deals are temporarily unavailable. Try again later.");
    assert.doesNotMatch(response.body, /HTTP 502|steampowered|epicgames/);
  });

  it("scheduled invocation posts to Discord, and a second invocation posts nothing", async () => {
    const first = await handler({}) as { posted: number };
    assert.equal(first.posted, 7);
    const second = await handler({}) as { posted: number };
    assert.equal(second.posted, 0);
  });
});
