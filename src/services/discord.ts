import "dotenv/config";
import type { Deal } from "./deals.js";

const MAX_EMBEDS_PER_MESSAGE = 10;
const STORE_LOGOS: Record<Deal["store"], string> = {
  Steam: "https://images.weserv.nl/?url=cdn.simpleicons.org%2Fsteam%2FFFFFFF&output=png&w=128",
  Epic: "https://images.weserv.nl/?url=cdn.simpleicons.org%2Fepicgames%2FFFFFFF&output=png&w=128",
};

function formatDate(value: string): string {
  return new Date(value).toLocaleString("en-US", {
    timeZone: "UTC",
    timeZoneName: "short",
  });
}

function toEmbed(deal: Deal) {
  const currentPrice = deal.isFree
    ? "🎁 **FREE**"
    : `💰 **${deal.salePrice ?? "On sale"}${deal.salePriceUSD ? ` / ${deal.salePriceUSD}` : ""}**`;
  const originalPrice = deal.regularPrice || deal.regularPriceUSD
    ? `~~${deal.regularPrice ?? ""}${deal.regularPriceUSD ? ` / ${deal.regularPriceUSD}` : ""}~~`
    : undefined;
  const price = [currentPrice, originalPrice, deal.discountPercent ? `🏷️ **${deal.discountPercent}% off**` : undefined]
    .filter(Boolean)
    .join("  ");
    console.log("Price:", deal);
  const availability = deal.startsAt
    ? `🟡 Opens: **${formatDate(deal.startsAt)}**`
    : "🟢 Available now";
  const endTimestamp = deal.endsAt ? Math.floor(new Date(deal.endsAt).getTime() / 1000) : undefined;
  const timing = endTimestamp
    ? `${availability}\n⏳ Ends <t:${endTimestamp}:R> (<t:${endTimestamp}:F>)`
    : `${availability}\n⏳ GET IT WHILE IT LASTS!`;

  return {
    title: `${deal.isFree ? "🎁" : "🔥"} ${deal.title}`.slice(0, 256),
    url: deal.url,
    description: price.slice(0, 4096),
    color: deal.isFree ? 0x57f287 : 0xff8a3d,
    author: {
      name: deal.store === "Epic" ? "Epic Games Store" : "Steam",
      icon_url: STORE_LOGOS[deal.store],
    },
    fields: [
      { name: " Availability", value: timing, inline: false },
      { name: "🔗 Open deal", value: `[View on ${deal.store}](${deal.url})`, inline: true },
    ],
    ...(deal.imageUrl ? { image: { url: deal.imageUrl } } : {}),
    footer: { text: "Ghost In Skull Deals" },
  };
}

export async function sendDealNotifications(deals: Deal[]): Promise<number> {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    console.info("Discord webhook is not configured; skipping Discord notifications.");
    return 0;
  }
  let sent = 0;
  console.log("Sending Discord notifications for", deals);

  for (let start = 0; start < deals.length; start += MAX_EMBEDS_PER_MESSAGE) {
    const embeds = deals.slice(start, start + MAX_EMBEDS_PER_MESSAGE).map(toEmbed);
    console.log(embeds);
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "Ghost Game Deals", embeds }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Discord webhook returned HTTP ${response.status}`);
    sent += embeds.length;
  }
  return sent;
}
