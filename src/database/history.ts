import { dedupeKey, type Deal, type Store } from "../services/deals.js";

/** One game that has been posted to Discord. Keyed by `dedupeKey`: per game on PC, per platform on consoles. */
export interface PostedRecord {
  key: string;
  store: Store;
  id: string;
  title: string;
  postedAt: string;
  isFree: boolean;
  discountPercent: number;
}

export interface HistoryStore {
  /** Returns the posted record (if any) for each deal, keyed by `dedupeKey(deal)`. */
  getRecords(deals: Deal[]): Promise<Map<string, PostedRecord>>;
  saveRecords(records: PostedRecord[]): Promise<void>;
}

export function toPostedRecord(deal: Deal, now: Date): PostedRecord {
  return {
    key: dedupeKey(deal),
    store: deal.store,
    id: deal.id,
    title: deal.title,
    postedAt: now.toISOString(),
    isFree: deal.isFree,
    discountPercent: deal.discountPercent,
  };
}

/**
 * A deal is a repeat if the same game was posted within the cooldown window.
 * The one exception: a game we posted as a discount that has now become free is worth a new post.
 */
export function isRepeat(deal: Deal, record: PostedRecord | undefined, now: Date, cooldownDays: number): boolean {
  if (!record) return false;
  const ageMs = now.getTime() - new Date(record.postedAt).getTime();
  if (!Number.isFinite(ageMs) || ageMs >= cooldownDays * 86_400_000) return false;
  if (deal.isFree && !record.isFree) return false;
  return true;
}

export function selectNewDeals(deals: Deal[], records: Map<string, PostedRecord>, now: Date, cooldownDays: number): Deal[] {
  return deals.filter((deal) => !isRepeat(deal, records.get(dedupeKey(deal)), now, cooldownDays));
}
