import type { Deal } from "../services/deals.js";
import { extractAssignedJson, formatMoney, getHtml } from "../utils/http.js";

/** xbox.com's public "Sales & Specials" page; the products are embedded in the page's preloaded state. */
export const xboxSalesUrl = (market: "en-IN" | "en-US") => `https://www.xbox.com/${market}/promotions/sales/sales-and-specials`;

interface XboxPrice {
  discountPercentage?: number;
  listPrice?: number;
  msrp?: number;
  currency?: string;
  endDateUtc?: string;
}
interface XboxProduct {
  productId?: string;
  title?: string;
  productKind?: string;
  availableOn?: string[];
  images?: Record<string, { url?: string } | undefined>;
  specificPrices?: { purchaseable?: XboxPrice[] };
}
interface XboxState { content?: { products?: { productSummaries?: Record<string, XboxProduct> } } }

export interface XboxRow {
  productId: string;
  title: string;
  discountPercent: number;
  isFree: boolean;
  regularPrice?: string;
  salePrice?: string;
  endsAt?: string;
  imageUrl?: string;
  platforms: string[];
}

const PLATFORM_NAMES: Record<string, string> = { XboxSeriesX: "Xbox Series X|S", XboxOne: "Xbox One", PC: "PC" };

/** "11/24/2026 09:59:59" (UTC) → ISO string. */
function parseXboxDate(value: string | undefined): string | undefined {
  const match = value ? /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(value) : null;
  if (!match) return undefined;
  const [, month, day, year, hour, minute, second] = match.map(Number) as number[];
  const date = new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!));
  return Number.isNaN(date.getTime()) || year! > 9000 ? undefined : date.toISOString();
}

export function parseXboxSalesPage(html: string): XboxRow[] {
  const state = extractAssignedJson(html, "window.__PRELOADED_STATE__") as XboxState | undefined;
  const summaries = state?.content?.products?.productSummaries;
  if (!summaries) throw new Error("Xbox sales page no longer contains product data");

  return Object.values(summaries).flatMap((product): XboxRow[] => {
    const price = product.specificPrices?.purchaseable?.[0];
    if (!product.productId || !product.title || product.productKind !== "Game" || !price) return [];
    const msrp = price.msrp ?? 0;
    const sale = price.listPrice ?? msrp;
    if (msrp <= 0 || sale >= msrp) return [];
    const isFree = sale === 0;
    return [{
      productId: product.productId,
      title: product.title.trim(),
      discountPercent: isFree ? 100 : Math.round(price.discountPercentage ?? ((msrp - sale) / msrp) * 100),
      isFree,
      regularPrice: formatMoney(msrp, price.currency),
      salePrice: formatMoney(sale, price.currency),
      endsAt: parseXboxDate(price.endDateUtc),
      imageUrl: product.images?.superHeroArt?.url ?? product.images?.boxArt?.url ?? product.images?.poster?.url,
      platforms: (product.availableOn ?? []).map((code) => PLATFORM_NAMES[code] ?? code),
    }];
  });
}

const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "game";

export async function fetchXboxDeals(): Promise<Deal[]> {
  const [india, us] = await Promise.all([
    getHtml(xboxSalesUrl("en-IN"), "Xbox (IN)").then(parseXboxSalesPage),
    getHtml(xboxSalesUrl("en-US"), "Xbox (US)").then(parseXboxSalesPage).catch(() => [] as XboxRow[]),
  ]);
  const usById = new Map(us.map((row) => [row.productId, row]));
  return india.map((row): Deal => {
    const usd = usById.get(row.productId);
    return {
      id: row.productId,
      store: "Xbox",
      title: row.title,
      url: `https://www.xbox.com/en-IN/games/store/${slug(row.title)}/${row.productId}`,
      imageUrl: row.imageUrl,
      regularPrice: row.regularPrice,
      salePrice: row.salePrice,
      regularPriceUSD: usd?.regularPrice,
      salePriceUSD: usd?.salePrice,
      discountPercent: row.discountPercent,
      isFree: row.isFree,
      endsAt: row.endsAt,
      platforms: row.platforms,
    };
  });
}
