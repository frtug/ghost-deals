import type { Deal } from "../services/deals.js";
import { getJson } from "../utils/http.js";

type Country = "in" | "us";

/**
 * Steam's store search (the same JSON the "infinite scroll" on the specials page uses).
 * category1=998 limits results to full games (no DLC/soundtracks).
 */
export const steamSearchUrl = (country: Country, kind: "specials" | "free") =>
  "https://store.steampowered.com/search/results/?infinite=1&start=0&specials=1&category1=998&l=english"
  + `&cc=${country}&count=${kind === "free" ? 50 : 100}${kind === "free" ? "&maxprice=free" : ""}`;

/** Used only to enrich deals with an end date and a large header image. */
export const steamFeaturedUrl = "https://store.steampowered.com/api/featuredcategories/?cc=in&l=english";

interface SteamSearchResponse { success?: number; results_html?: string; }
interface SteamFeaturedResponse {
  specials?: { items?: Array<{ id?: number; discount_expiration?: number; header_image?: string }> };
}

export interface SteamSearchRow {
  appId: string;
  title: string;
  discountPercent: number;
  isFree: boolean;
  regularPrice?: string;
  salePrice?: string;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&quot;": "\"", "&#39;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };
function decodeHtml(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&(amp|quot|#39|apos|lt|gt|nbsp);/g, (entity) => ENTITIES[entity] ?? entity)
    .trim();
}

const match = (text: string, pattern: RegExp) => pattern.exec(text)?.[1];

/** Parses the `results_html` fragment of a Steam search response. Bundles/packages are skipped. */
export function parseSteamSearchHtml(html: string): SteamSearchRow[] {
  const rows: SteamSearchRow[] = [];
  for (const chunk of html.split(/(?=<a\s)/)) {
    if (!chunk.includes("search_result_row")) continue;
    const appId = match(chunk, /data-ds-appid="(\d+)"/);
    const title = match(chunk, /<span class="title">([\s\S]*?)<\/span>/);
    if (!appId || !title || /data-ds-(bundleid|packageid)=/.test(chunk)) continue;

    const discount = Number(match(chunk, /data-discount="(\d+)"/) ?? match(chunk, /discount_pct[^>]*>\s*-(\d+)%/) ?? 0);
    const finalCents = match(chunk, /data-price-final="(\d+)"/);
    const regularPrice = match(chunk, /class="discount_original_price">([^<]*)</);
    const salePrice = match(chunk, /class="discount_final_price[^"]*">([^<]*)</);
    rows.push({
      appId,
      title: decodeHtml(title),
      discountPercent: Number.isFinite(discount) ? discount : 0,
      isFree: finalCents === "0" && discount > 0,
      regularPrice: regularPrice ? decodeHtml(regularPrice) : undefined,
      salePrice: salePrice ? decodeHtml(salePrice) : undefined,
    });
  }
  return rows;
}

async function search(country: Country, kind: "specials" | "free"): Promise<SteamSearchRow[]> {
  const label = `Steam search (${kind}, ${country.toUpperCase()})`;
  const payload = await getJson<SteamSearchResponse>(steamSearchUrl(country, kind), label);
  if (payload.success !== 1 || typeof payload.results_html !== "string") throw new Error(`${label} returned an unexpected payload`);
  return parseSteamSearchHtml(payload.results_html);
}

/** Never throws: if the USD storefront or featured list is unavailable, deals are still posted without them. */
async function optional<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try { return await promise; } catch { return fallback; }
}

export async function fetchSteamDeals(): Promise<Deal[]> {
  const [specials, free, usSpecials, usFree, featured] = await Promise.all([
    search("in", "specials"),
    optional(search("in", "free"), []),
    optional(search("us", "specials"), []),
    optional(search("us", "free"), []),
    optional(getJson<SteamFeaturedResponse>(steamFeaturedUrl, "Steam featured"), {} as SteamFeaturedResponse),
  ]);

  const usById = new Map([...usSpecials, ...usFree].map((row) => [row.appId, row]));
  const featuredById = new Map((featured.specials?.items ?? []).filter((item) => item.id).map((item) => [String(item.id), item]));
  const seen = new Set<string>();

  return [...free, ...specials].flatMap((row): Deal[] => {
    if (seen.has(row.appId)) return [];
    seen.add(row.appId);
    const us = usById.get(row.appId);
    const extra = featuredById.get(row.appId);
    return [{
      id: row.appId,
      store: "Steam",
      title: row.title,
      url: `https://store.steampowered.com/app/${row.appId}/`,
      imageUrl: extra?.header_image ?? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${row.appId}/header.jpg`,
      regularPrice: row.regularPrice,
      salePrice: row.isFree ? "Free" : row.salePrice,
      regularPriceUSD: us?.regularPrice,
      salePriceUSD: us ? (us.isFree ? "Free" : us.salePrice) : undefined,
      discountPercent: row.isFree ? 100 : row.discountPercent,
      isFree: row.isFree,
      endsAt: extra?.discount_expiration ? new Date(extra.discount_expiration * 1000).toISOString() : undefined,
    }];
  });
}
