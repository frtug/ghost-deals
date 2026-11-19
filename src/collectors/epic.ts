import type { Deal } from "../services/deals.js";
import { getJson } from "../utils/http.js";

export const epicUrl = (country: "IN" | "US") => {
  const locale = country === "IN" ? "en-IN" : "en-US";
  return `https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=${locale}&country=${country}&allowCountries=${country}`;
};

interface EpicOffer { startDate?: string; endDate?: string; }
export interface EpicElement {
  id?: string;
  title?: string;
  productSlug?: string | null;
  offerMappings?: Array<{ pageSlug?: string; pageType?: string }> | null;
  catalogNs?: { mappings?: Array<{ pageSlug?: string; pageType?: string }> | null };
  keyImages?: Array<{ type?: string; url?: string }>;
  price?: {
    totalPrice?: {
      /** Minor units (paise / cents). */
      originalPrice?: number;
      discountPrice?: number;
      fmtPrice?: { originalPrice?: string; discountPrice?: string };
    };
  };
  promotions?: { promotionalOffers?: Array<{ promotionalOffers?: EpicOffer[] }> } | null;
}
export interface EpicResponse { data?: { Catalog?: { searchStore?: { elements?: EpicElement[] } } } }

const IMAGE_PREFERENCE = ["OfferImageWide", "DieselStoreFrontWide", "featuredMedia", "Thumbnail", "OfferImageTall"];

function activeOffer(element: EpicElement, now: Date): EpicOffer | undefined {
  const offers = element.promotions?.promotionalOffers?.flatMap((group) => group.promotionalOffers ?? []) ?? [];
  return offers.find((offer) => (!offer.startDate || new Date(offer.startDate) <= now)
    && (!offer.endDate || new Date(offer.endDate) > now));
}

function pageUrl(element: EpicElement): string {
  const slug = element.offerMappings?.find((m) => m.pageSlug)?.pageSlug
    ?? element.catalogNs?.mappings?.find((m) => m.pageSlug)?.pageSlug
    ?? element.productSlug?.replace(/\/home$/, "");
  return slug && slug !== "[]" ? `https://store.epicgames.com/p/${slug}` : "https://store.epicgames.com/free-games";
}

function image(element: EpicElement): string | undefined {
  const images = element.keyImages ?? [];
  for (const type of IMAGE_PREFERENCE) {
    const url = images.find((img) => img.type === type && img.url)?.url;
    if (url) return url;
  }
  return images.find((img) => img.url)?.url;
}

/**
 * Turns Epic's promotions feed into deals. Only games with an offer running *now* are kept.
 * Note: Epic's `totalPrice.discount` is a money amount, not a percent, so the percent is computed.
 */
export function parseEpicDeals(payload: EpicResponse, usPayload: EpicResponse | undefined, now: Date): Deal[] {
  const usById = new Map((usPayload?.data?.Catalog?.searchStore?.elements ?? [])
    .filter((game) => game.id).map((game) => [game.id!, game.price?.totalPrice]));

  return (payload.data?.Catalog?.searchStore?.elements ?? []).flatMap((game): Deal[] => {
    const offer = activeOffer(game, now);
    const price = game.price?.totalPrice;
    if (!game.id || !game.title || !offer || !price) return [];
    if (/^mystery game/i.test(game.title)) return [];
    const original = price.originalPrice ?? 0;
    const final = price.discountPrice ?? original;
    if (original <= 0 || final >= original) return []; // permanently free-to-play or no real discount
    const isFree = final === 0;
    const usd = usById.get(game.id);
    return [{
      id: game.id,
      store: "Epic",
      title: game.title.trim(),
      url: pageUrl(game),
      imageUrl: image(game),
      regularPrice: price.fmtPrice?.originalPrice,
      salePrice: isFree ? "Free" : price.fmtPrice?.discountPrice,
      regularPriceUSD: usd?.fmtPrice?.originalPrice,
      salePriceUSD: usd ? (usd.discountPrice === 0 ? "Free" : usd.fmtPrice?.discountPrice) : undefined,
      discountPercent: isFree ? 100 : Math.round(((original - final) / original) * 100),
      isFree,
      endsAt: offer.endDate ? new Date(offer.endDate).toISOString() : undefined,
    }];
  });
}

export async function fetchEpicDeals(now = new Date()): Promise<Deal[]> {
  const [india, us] = await Promise.all([
    getJson<EpicResponse>(epicUrl("IN"), "Epic (IN)"),
    getJson<EpicResponse>(epicUrl("US"), "Epic (US)").catch(() => undefined),
  ]);
  return parseEpicDeals(india, us, now);
}
