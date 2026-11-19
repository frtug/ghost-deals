import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { buildEmbed, buildMessages, sendDealNotifications } from "../src/services/discord.js";
import type { Deal } from "../src/services/deals.js";
import { json, mockFetch } from "./helpers.js";

const WEBHOOK = "https://discord.test/api/webhooks/1/token";
const now = new Date("2026-11-19T00:00:00Z");
const make = (i: number, overrides: Partial<Deal> = {}): Deal => ({
  id: String(i), store: i % 2 ? "Epic" : "Steam", title: `Game ${i}`, url: `https://example.test/${i}`,
  imageUrl: `https://img.test/${i}.jpg`, regularPrice: "₹1,000.00", salePrice: "₹200.00",
  regularPriceUSD: "$20.00", salePriceUSD: "$4.00", discountPercent: 80, isFree: false, ...overrides,
});

/** Discord's documented embed limits. */
function assertWithinDiscordLimits(message: ReturnType<typeof buildMessages>[number]) {
  assert.ok(message.embeds.length <= 10);
  let total = 0;
  for (const embed of message.embeds) {
    assert.ok(embed.title.length <= 256);
    assert.ok(embed.description.length <= 4096);
    assert.ok(embed.fields.length <= 25);
    for (const field of embed.fields) {
      assert.ok(field.name.length > 0 && field.name.length <= 256);
      assert.ok(field.value.length > 0 && field.value.length <= 1024);
    }
    total += embed.title.length + embed.description.length + embed.footer.text.length + embed.author.name.length
      + embed.fields.reduce((sum, f) => sum + f.name.length + f.value.length, 0);
  }
  assert.ok(total <= 6000, `embed text ${total} exceeds 6000`);
  assert.ok((message.content ?? "").length <= 2000);
}

describe("buildEmbed", () => {
  it("renders a discounted deal with both regional prices, end time and a call to action", () => {
    const embed = buildEmbed(make(2, { endsAt: "2026-11-26T16:00:00.000Z" }), now);
    assert.equal(embed.title, "Game 2");
    assert.equal(embed.url, "https://example.test/2");
    assert.match(embed.description, /80% OFF/);
    assert.equal(embed.author.name, "Steam");
    assert.deepEqual(embed.image, { url: "https://img.test/2.jpg" });
    const byName = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));
    assert.equal(byName["🇮🇳 India"], "**₹200.00**  ~~₹1,000.00~~");
    assert.equal(byName["🇺🇸 US"], "**$4.00**  ~~$20.00~~");
    assert.match(byName["⏳ Ends"]!, /<t:1795708800:R>/);
    assert.match(embed.fields.at(-1)!.value, /\[🛒 View on Steam →\]\(https:\/\/example\.test\/2\)/);
    assert.equal(embed.timestamp, now.toISOString());
  });

  it("renders free games in green with a claim button", () => {
    const embed = buildEmbed(make(1, { isFree: true, discountPercent: 100, salePrice: "Free", salePriceUSD: "Free" }), now);
    assert.equal(embed.color, 0x57f287);
    assert.match(embed.description, /FREE TO KEEP/);
    assert.match(embed.fields.at(-1)!.value, /Claim now/);
    assert.equal(embed.author.name, "Epic Games Store");
  });

  it("copes with missing prices, image and end date", () => {
    const embed = buildEmbed({ id: "x", store: "Steam", title: "T".repeat(400), url: "https://e.test", discountPercent: 70, isFree: false }, now);
    assert.equal(embed.title.length, 256);
    assert.equal(embed.image, undefined);
    assert.deepEqual(embed.fields.map((f) => f.name), ["⏳ Ends", "​"]);
    assert.equal(embed.fields[0]!.value, "Limited time");
  });
});

describe("buildMessages", () => {
  it("batches 10 embeds per message, adds a header once, and disables @mentions", () => {
    const deals = Array.from({ length: 23 }, (_, i) => make(i, { isFree: i < 2, title: `@everyone ${"x".repeat(240)} ${i}` }));
    const messages = buildMessages(deals, now);
    assert.deepEqual(messages.map((m) => m.embeds.length), [10, 10, 3]);
    assert.match(messages[0]!.content!, /2\*\* free games.*21\*\* deals/s);
    assert.equal(messages[1]!.content, undefined);
    for (const message of messages) {
      assert.deepEqual(message.allowed_mentions, { parse: [] });
      assertWithinDiscordLimits(message);
    }
  });
});

describe("sendDealNotifications", () => {
  let restore = () => {};
  afterEach(() => restore());

  it("posts every batch and reports each one after it succeeds", async () => {
    const mock = mockFetch([[(u) => u === WEBHOOK, () => new Response(null, { status: 204 })]]);
    restore = mock.restore;
    const reported: string[][] = [];
    const sent = await sendDealNotifications(WEBHOOK, Array.from({ length: 12 }, (_, i) => make(i)), async (batch) => {
      reported.push(batch.map((d) => d.id));
    }, now);
    assert.equal(sent, 12);
    assert.equal(mock.requests.length, 2);
    assert.deepEqual(reported.map((b) => b.length), [10, 2]);
  });

  it("waits and retries when Discord rate-limits (429)", async () => {
    let calls = 0;
    const mock = mockFetch([[() => true, () => (++calls === 1 ? json({ retry_after: 0.05 }, 429) : new Response(null, { status: 204 }))]]);
    restore = mock.restore;
    assert.equal(await sendDealNotifications(WEBHOOK, [make(1)]), 1);
    assert.equal(calls, 2);
  });

  it("stops on a hard failure and only reports batches that really went out", async () => {
    let calls = 0;
    const mock = mockFetch([[() => true, () => (++calls === 1 ? new Response(null, { status: 204 }) : new Response("Unknown Webhook", { status: 404 }))]]);
    restore = mock.restore;
    const reported: number[] = [];
    await assert.rejects(
      sendDealNotifications(WEBHOOK, Array.from({ length: 15 }, (_, i) => make(i)), async (batch) => { reported.push(batch.length); }),
      /HTTP 404: Unknown Webhook/,
    );
    assert.deepEqual(reported, [10]);
  });
});
