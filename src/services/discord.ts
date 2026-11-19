import { channelOf, type Deal, type Store } from "./deals.js";

const MAX_EMBEDS_PER_MESSAGE = 10;
const MAX_ATTEMPTS = 3;

const favicon = (domain: string) => `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;

const STORES: Record<Store, { name: string; home: string; icon: string; color: number; cta: string; badge: string }> = {
  Steam: {
    name: "Steam",
    home: "https://store.steampowered.com/",
    icon: "https://images.weserv.nl/?url=cdn.simpleicons.org%2Fsteam%2FFFFFFF&output=png&w=128",
    color: 0x66c0f4,
    cta: "View on Steam",
    badge: "⬛",
  },
  Epic: {
    name: "Epic Games Store",
    home: "https://store.epicgames.com/free-games",
    icon: "https://images.weserv.nl/?url=cdn.simpleicons.org%2Fepicgames%2FFFFFFF&output=png&w=128",
    color: 0x0078f2,
    cta: "View on Epic",
    badge: "🟦",
  },
  Xbox: {
    name: "Xbox Store",
    home: "https://www.xbox.com/en-IN/promotions/sales/sales-and-specials",
    icon: favicon("xbox.com"),
    color: 0x107c10,
    cta: "View on Xbox",
    badge: "🟩",
  },
  Nintendo: {
    name: "Nintendo eShop (US)",
    home: "https://www.nintendo.com/us/store/sales-and-deals/",
    icon: favicon("nintendo.com"),
    color: 0xe60012,
    cta: "View on Nintendo eShop",
    badge: "🟥",
  },
};
const FREE_COLOR = 0x57f287;

export interface DiscordEmbed {
  title: string;
  url: string;
  description: string;
  color: number;
  author: { name: string; url: string; icon_url: string };
  fields: Array<{ name: string; value: string; inline: boolean }>;
  image?: { url: string };
  footer: { text: string; icon_url?: string };
  timestamp: string;
}

export interface DiscordMessage {
  username: string;
  content?: string;
  embeds: DiscordEmbed[];
  allowed_mentions: { parse: string[] };
}

function priceLine(sale: string | undefined, regular: string | undefined): string | undefined {
  if (!sale && !regular) return undefined;
  return [sale ? `**${sale}**` : undefined, regular && regular !== sale ? `~~${regular}~~` : undefined]
    .filter(Boolean).join("  ");
}

export function buildEmbed(deal: Deal, now = new Date()): DiscordEmbed {
  const store = STORES[deal.store];
  const headline = deal.isFree
    ? "### 🎁 FREE TO KEEP\nClaim it and it's yours forever."
    : `### 🔥 ${deal.discountPercent}% OFF`;

  const fields: DiscordEmbed["fields"] = [];
  // Platform gets its own row so prices + end date line up underneath it.
  if (deal.platforms?.length) fields.push({ name: "🕹️ Platform", value: deal.platforms.join(", ").slice(0, 1024), inline: false });
  const inr = priceLine(deal.salePrice, deal.regularPrice);
  const usd = priceLine(deal.salePriceUSD, deal.regularPriceUSD);
  if (inr) fields.push({ name: "🇮🇳 India", value: inr, inline: true });
  if (usd) fields.push({ name: "🇺🇸 US", value: usd, inline: true });

  const end = deal.endsAt ? Math.floor(new Date(deal.endsAt).getTime() / 1000) : NaN;
  fields.push({
    name: "⏳ Ends",
    value: Number.isFinite(end) ? `<t:${end}:R>\n<t:${end}:f>` : "Limited time",
    inline: true,
  });
  fields.push({ name: "​", value: `**[${deal.isFree ? "🎮 Claim now" : `🛒 ${store.cta}`} →](${deal.url})**`, inline: false });

  return {
    title: deal.title.slice(0, 256),
    url: deal.url,
    description: headline,
    color: deal.isFree ? FREE_COLOR : store.color,
    author: { name: store.name, url: store.home, icon_url: store.icon },
    fields,
    ...(deal.imageUrl ? { image: { url: deal.imageUrl } } : {}),
    footer: { text: "Ghost Game Deals • prices can change any time" },
    timestamp: now.toISOString(),
  };
}

function summary(deals: Deal[]): string {
  const free = deals.filter((deal) => deal.isFree).length;
  const discounted = deals.length - free;
  const parts = [
    free ? `🎁 **${free}** free game${free === 1 ? "" : "s"}` : undefined,
    discounted ? `🔥 **${discounted}** deal${discounted === 1 ? "" : "s"}` : undefined,
  ].filter(Boolean);
  const isConsole = deals.some((deal) => channelOf(deal.store) === "console");
  if (!isConsole) return `## 👻 New PC game deals\n${parts.join("  •  ")}`;
  const byStore = (Object.keys(STORES) as Store[])
    .map((store) => [store, deals.filter((deal) => deal.store === store).length] as const)
    .filter(([, count]) => count)
    .map(([store, count]) => `${STORES[store].badge} ${store} **${count}**`);
  return `## 🎮 New console deals\n${parts.join("  •  ")}\n${byStore.join("  •  ")}`;
}

/** Splits deals into webhook messages of ≤10 embeds; only the first message carries the header. */
export function buildMessages(deals: Deal[], now = new Date()): DiscordMessage[] {
  const messages: DiscordMessage[] = [];
  for (let start = 0; start < deals.length; start += MAX_EMBEDS_PER_MESSAGE) {
    messages.push({
      username: "Ghost Game Deals",
      ...(start === 0 ? { content: summary(deals) } : {}),
      embeds: deals.slice(start, start + MAX_EMBEDS_PER_MESSAGE).map((deal) => buildEmbed(deal, now)),
      allowed_mentions: { parse: [] },
    });
  }
  return messages;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function post(webhookUrl: string, message: DiscordMessage): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return;
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= MAX_ATTEMPTS) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Discord webhook returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
    }
    let waitSeconds = attempt;
    if (response.status === 429) {
      const body = await response.json().catch(() => ({})) as { retry_after?: number };
      waitSeconds = Number(body.retry_after ?? response.headers.get("retry-after") ?? 1);
    }
    await sleep(Math.min(Math.max(waitSeconds, 0.1), 10) * 1000);
  }
}

/**
 * Posts deals in batches. `onBatchSent` runs after every successful message so the caller can record
 * exactly what reached Discord — a failure halfway through will not cause repeats on the next run.
 */
export async function sendDealNotifications(
  webhookUrl: string,
  deals: Deal[],
  onBatchSent: (sent: Deal[]) => Promise<void> = async () => {},
  now = new Date(),
): Promise<number> {
  let sent = 0;
  for (const message of buildMessages(deals, now)) {
    const batch = deals.slice(sent, sent + message.embeds.length);
    await post(webhookUrl, message);
    sent += batch.length;
    await onBatchSent(batch);
  }
  return sent;
}
