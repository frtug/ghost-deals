import type { Deal } from "../services/deals.js";
import { extractNextData, formatMoney, getHtml } from "../utils/http.js";

/** Nintendo's public US "Sales & deals" page (there is no Indian eShop, so prices are USD). */
export const nintendoDealsUrl = "https://www.nintendo.com/us/store/sales-and-deals/";

interface NintendoProduct {
  name?: string;
  nsuid?: string;
  sku?: string;
  urlKey?: string | null;
  dlcType?: string | null;
  platform?: string | { label?: string } | null;
  topLevelCategory?: { code?: string } | null;
  prices?: { currency?: string; discounted?: boolean; regularPrice?: number; finalPrice?: number; percentOff?: number } | null;
  eshopDetails?: { discountPriceEnd?: string | null } | null;
  productImage?: { publicId?: string } | null;
}
interface NintendoPage { props?: { pageProps?: { page?: { content?: { merchandisedGrid?: NintendoProduct[] } } } } }

const imageUrl = (publicId: string) =>
  `https://assets.nintendo.com/image/upload/ar_16:9,c_lpad,w_1240/b_white/f_auto/q_auto/${publicId.replace(/^\//, "")}`;

export function parseNintendoDealsPage(html: string): Deal[] {
  const grid = (extractNextData(html) as NintendoPage | undefined)?.props?.pageProps?.page?.content?.merchandisedGrid;
  if (!Array.isArray(grid)) throw new Error("Nintendo deals page no longer contains product data");

  return grid.flatMap((product): Deal[] => {
    const price = product.prices;
    const id = product.nsuid ?? product.sku;
    if (!id || !product.name || !price) return [];
    // Only games (and game bundles) — skip DLC, soundtracks, hardware.
    if (product.topLevelCategory?.code !== "GAMES" || product.dlcType === "Individual") return [];
    const regular = price.regularPrice ?? 0;
    const final = price.finalPrice ?? regular;
    if (regular <= 0 || final >= regular) return [];
    const isFree = final === 0;
    const platform = typeof product.platform === "string" ? product.platform : product.platform?.label;
    return [{
      id,
      store: "Nintendo",
      title: product.name.trim(),
      url: product.urlKey ? `https://www.nintendo.com/us/store/products/${product.urlKey}/` : nintendoDealsUrl,
      imageUrl: product.productImage?.publicId ? imageUrl(product.productImage.publicId) : undefined,
      regularPriceUSD: formatMoney(regular, price.currency),
      salePriceUSD: formatMoney(final, price.currency),
      discountPercent: isFree ? 100 : Math.round(price.percentOff ?? ((regular - final) / regular) * 100),
      isFree,
      endsAt: product.eshopDetails?.discountPriceEnd ?? undefined,
      platforms: platform ? [platform] : undefined,
    }];
  });
}

export async function fetchNintendoDeals(): Promise<Deal[]> {
  return parseNintendoDealsPage(await getHtml(nintendoDealsUrl, "Nintendo (US)"));
}
