import type { Deal } from "../services/deals.js";

const endpoint = (country: "IN" | "US", locale: "en-IN" | "en-US") => `https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=${locale}&country=${country}&allowCountries=${country}`;

interface EpicImage { url?: string; }
interface EpicPrice { totalPrice?: { fmtPrice?: { originalPrice?: string; discountPrice?: string }; discount?: number }; }
interface EpicPromotions { promotionalOffers?: Array<{ promotionalOffers?: Array<{ startDate?: string; endDate?: string }> }>; }
interface EpicElement {
  id?: string; title?: string; productSlug?: string; offerMappings?: Array<{ pageSlug?: string }>;
  catalogNs?: { mappings?: Array<{ pageSlug?: string }> };
  keyImages?: EpicImage[]; price?: EpicPrice; promotions?: EpicPromotions;
}
interface EpicResponse { data?: { Catalog?: { searchStore?: { elements?: EpicElement[] } } } }

function activeOffer(element: EpicElement, now: Date): { startDate?: string; endDate?: string } | undefined {
  const offers = element.promotions?.promotionalOffers?.flatMap((group) => group.promotionalOffers ?? []) ?? [];
  return offers.find((offer) => (!offer.startDate || new Date(offer.startDate) <= now)
    && (!offer.endDate || new Date(offer.endDate) > now));
}

export async function fetchEpicDeals(): Promise<Deal[]> {
  const options = { headers: { "User-Agent": "GhostGameDeals/0.1 (local MVP)" }, signal: AbortSignal.timeout(15_000) };
  const [indiaResponse, usdResponse] = await Promise.all([fetch(endpoint("IN", "en-IN"), options), fetch(endpoint("US", "en-US"), options)]);
  if (!indiaResponse.ok) throw new Error(`Epic India returned HTTP ${indiaResponse.status}`);
  if (!usdResponse.ok) throw new Error(`Epic USD pricing returned HTTP ${usdResponse.status}`);
  const [indiaPayload, usdPayload] = await Promise.all([indiaResponse.json(), usdResponse.json()]) as [EpicResponse, EpicResponse];
  const elements = indiaPayload.data?.Catalog?.searchStore?.elements ?? [];
  const usdElements = new Map((usdPayload.data?.Catalog?.searchStore?.elements ?? []).filter((game) => game.id).map((game) => [game.id!, game]));
  const now = new Date();
  return elements.flatMap((game): Deal[] => {
    const offer = activeOffer(game, now);
    if (!game.id || !game.title || !offer) return [];
    const pageSlug = game.productSlug || game.offerMappings?.[0]?.pageSlug || game.catalogNs?.mappings?.[0]?.pageSlug;
    const price = game.price?.totalPrice;
    const usdPrice = usdElements.get(game.id)?.price?.totalPrice;
    const discountPrice = price?.fmtPrice?.discountPrice;
    return [{
      id: game.id, store: "Epic", title: game.title,
      url: pageSlug ? `https://store.epicgames.com/p/${pageSlug}` : "https://store.epicgames.com/free-games",
      imageUrl: game.keyImages?.find((image) => image.url)?.url,
      regularPrice: price?.fmtPrice?.originalPrice,
      salePrice: discountPrice ?? "₹0.00",
      regularPriceUSD: usdPrice?.fmtPrice?.originalPrice,
      salePriceUSD: usdPrice?.fmtPrice?.discountPrice ?? "$0.00",
      discountPercent: price?.discount ?? 100, isFree: true,
      startsAt: offer.startDate, endsAt: offer.endDate,
    }];
  });
}
