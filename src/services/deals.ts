export type Store = "Steam" | "Epic" | "Nintendo" | "Xbox";
/** Each channel posts to its own Discord webhook. */
export type Channel = "pc" | "console";

const CHANNEL: Record<Store, Channel> = { Steam: "pc", Epic: "pc", Nintendo: "console", Xbox: "console" };
export const channelOf = (store: Store): Channel => CHANNEL[store];

export interface Deal {
  id: string;
  store: Store;
  title: string;
  url: string;
  imageUrl?: string;
  /** Prices are display strings straight from the store (India storefront). */
  regularPrice?: string;
  salePrice?: string;
  /** Same game on the US storefront, when available. */
  regularPriceUSD?: string;
  salePriceUSD?: string;
  /** 0–100. A free giveaway is 100. */
  discountPercent: number;
  isFree: boolean;
  endsAt?: string;
  /** e.g. ["Nintendo Switch"] or ["Xbox Series X|S", "PC"]. */
  platforms?: string[];
}

export interface CollectionResult { deals: Deal[]; failedStores: string[]; }

/** Free giveaways always qualify; paid games need a discount strictly above the threshold. */
export function qualifies(deal: Deal, minDiscountPercent: number): boolean {
  return deal.isFree || deal.discountPercent > minDiscountPercent;
}

/**
 * Normalised game name used to detect the same game across stores and runs,
 * e.g. "DOOM™ Eternal" on Steam and "DOOM Eternal" on Epic share one key.
 */
export function titleKey(title: string): string {
  return title
    .replace(/[\u2122\u00ae\u00a9\u2120]/g, "") // ™ ® © ℠ — strip before NFKD, which turns ™ into "TM"
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // accents: "Pokémon" → "pokemon"
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Identity used for "have we already posted this?".
 * PC: one key per game, so Steam and Epic copies of the same game collapse into one post.
 * Console: one key per platform, because a Switch owner still wants to hear about a deal an Xbox owner already saw.
 */
export function dedupeKey(deal: Pick<Deal, "store" | "title">): string {
  const key = titleKey(deal.title);
  return channelOf(deal.store) === "pc" ? key : `${deal.store.toLowerCase()}:${key}`;
}

/** Free first, then biggest discount, then alphabetical. */
export function compareDeals(a: Deal, b: Deal): number {
  return Number(b.isFree) - Number(a.isFree)
    || b.discountPercent - a.discountPercent
    || a.title.localeCompare(b.title);
}

/** Keeps one deal per dedupe key (the best one if a PC game is on both stores) and sorts the result. */
export function dedupeDeals(deals: Deal[]): Deal[] {
  const best = new Map<string, Deal>();
  for (const deal of deals) {
    if (!titleKey(deal.title) || !deal.url) continue;
    const key = dedupeKey(deal);
    const existing = best.get(key);
    if (!existing || compareDeals(deal, existing) < 0) best.set(key, deal);
  }
  return [...best.values()].sort(compareDeals);
}

type Collector = { store: Store; fetch: () => Promise<Deal[]> };

/** Runs every collector; one store failing does not stop the other. Fails only if all fail. */
export async function collectDeals(collectors: Collector[], minDiscountPercent: number): Promise<CollectionResult> {
  const results = await Promise.allSettled(collectors.map((collector) => collector.fetch()));
  const deals: Deal[] = [];
  const failedStores: string[] = [];
  results.forEach((result, index) => {
    const store = collectors[index]!.store;
    if (result.status === "fulfilled") deals.push(...result.value);
    else failedStores.push(`${store}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
  });
  if (failedStores.length === collectors.length) throw new Error(`All stores failed:\n${failedStores.join("\n")}`);
  return {
    deals: dedupeDeals(deals.filter((deal) => qualifies(deal, minDiscountPercent))),
    failedStores,
  };
}
