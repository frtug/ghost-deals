export type Store = "Steam" | "Epic";

export interface Deal {
  id: string;
  store: Store;
  title: string;
  url: string;
  imageUrl?: string;
  regularPrice?: string;
  salePrice?: string;
  regularPriceUSD?: string;
  salePriceUSD?: string;
  discountPercent?: number;
  isFree: boolean;
  startsAt?: string;
  endsAt?: string;
}

export interface CollectionResult { deals: Deal[]; failedStores: string[]; }

export function normalizeDeals(deals: Deal[]): Deal[] {
  const seen = new Set<string>();
  return deals.filter((deal) => {
    const key = `${deal.store}:${deal.id}`;
    if (!deal.title.trim() || !deal.url || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => Number(b.isFree) - Number(a.isFree)
    || (b.discountPercent ?? 0) - (a.discountPercent ?? 0)
    || a.title.localeCompare(b.title));
}

export async function collectDeals(): Promise<Deal[]> {
  return (await collectDealResults()).deals;
}

export async function collectDealResults(): Promise<CollectionResult> {
  const { fetchSteamDeals } = await import("../collectors/steam.js");
  const { fetchEpicDeals } = await import("../collectors/epic.js");
  const results = await Promise.allSettled([fetchSteamDeals(), fetchEpicDeals()]);
  const deals: Deal[] = [];
  const errors: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") deals.push(...result.value);
    else errors.push(`${index === 0 ? "Steam" : "Epic"}: ${String(result.reason)}`);
  });
  if (!deals.length && errors.length) throw new Error(errors.join("\n"));
  return { deals: normalizeDeals(deals), failedStores: errors };
}
