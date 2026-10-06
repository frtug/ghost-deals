import type { Deal } from "../services/deals.js";

const endpoint = (country: "in" | "us") => `https://store.steampowered.com/api/featuredcategories/?cc=${country}&l=en`;

interface SteamItem {
  id?: number;
  name?: string;
  discounted?: boolean;
  discount_percent?: number;
  final_price?: number;
  original_price?: number;
  header_image?: string;
  currency?: string;
  discount_expiration?: Date | number;
}

interface SteamResponse { specials?: { items?: SteamItem[] }; }
interface SteamDetailsResponse {
  [appId: string]: {
    success?: boolean;
    data?: { price_overview?: { currency?: string; final_formatted?: string; initial_formatted?: string } };
  };
}

export async function fetchSteamDeals(): Promise<Deal[]> {
  const options = { headers: { "User-Agent": "GhostGameDeals/0.1 (local MVP)" }, signal: AbortSignal.timeout(15_000) };
  const [indiaResponse, usdResponse] = await Promise.all([fetch(endpoint("in"), options), fetch(endpoint("us"), options)]);
  if (!indiaResponse.ok) throw new Error(`Steam India returned HTTP ${indiaResponse.status}`);
  if (!usdResponse.ok) throw new Error(`Steam USD pricing returned HTTP ${usdResponse.status}`);
  const [indiaData, usdData] = await Promise.all([indiaResponse.json(), usdResponse.json()]) as [SteamResponse, SteamResponse];
  const usdItems = new Map((usdData.specials?.items ?? []).filter((item) => item.id).map((item) => [item.id!, item]));
  const indiaItems = indiaData.specials?.items ?? [];
  const missingUsdItems = indiaItems.filter((item) => item.id && !usdItems.has(item.id));
  const usdFallbacks = await Promise.all(missingUsdItems.map(async (item) => {
    try {
      const response = await fetch(`https://store.steampowered.com/api/appdetails?appids=${item.id}&cc=us&l=en`, {
        headers: { "User-Agent": "GhostGameDeals/0.1 (local MVP)" }, signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) return [item.id!, undefined] as const;
      const result = await response.json() as SteamDetailsResponse;
      return [item.id!, result[String(item.id)]?.data?.price_overview] as const;
    } catch {
      return [item.id!, undefined] as const;
    }
  }));
  const fallbackById = new Map(usdFallbacks);
  return indiaItems.flatMap((item): Deal[] => {
    if (!item.id || !item.name) return [];
    if ((item.discount_percent ?? 0) <= 50) return [];
    const money = (minor: number | undefined, currency: string) => minor === undefined ? undefined
      : new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency }).format(minor / 100);
    const usd = usdItems.get(item.id);

    return [{
      id: String(item.id), store: "Steam", title: item.name,
      url: `https://store.steampowered.com/app/${item.id}/`,
      imageUrl: item.header_image,
      regularPrice: money(item.original_price, item.currency ?? "INR"), salePrice: money(item.final_price, item.currency ?? "INR"),
      salePriceUSD: usd ? money(usd.final_price, usd.currency ?? "USD") : fallbackById.get(item.id)?.final_formatted,
      discountPercent: item.discount_percent, isFree: item.final_price === 0,
      endsAt: item.discount_expiration
        ? new Date(typeof item.discount_expiration === "number" ? item.discount_expiration * 1000 : item.discount_expiration).toISOString()
        : undefined,
    }];
  });
}
