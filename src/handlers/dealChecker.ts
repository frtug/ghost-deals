import { loadSettings, type Settings } from "../config.js";
import { fetchEpicDeals } from "../collectors/epic.js";
import { fetchNintendoDeals } from "../collectors/nintendo.js";
import { fetchSteamDeals } from "../collectors/steam.js";
import { fetchXboxDeals } from "../collectors/xbox.js";
import { DynamoHistoryStore } from "../database/dynamodb.js";
import { selectNewDeals, toPostedRecord, type HistoryStore } from "../database/history.js";
import { FileHistoryStore } from "../database/localStore.js";
import {
  DynamoSnapshotStore, FileSnapshotStore, liveDeals, mergeSnapshot, type SnapshotStore,
} from "../database/snapshot.js";
import { channelOf, collectDeals, type Channel, type Deal, type Store } from "../services/deals.js";
import { sendDealNotifications } from "../services/discord.js";
import { logger } from "../utils/logger.js";

export interface ChannelSummary { found: number; newDeals: number; posted: number; deferred: number; error?: string }

export interface RunSummary {
  found: number;
  newDeals: number;
  posted: number;
  deferred: number;
  failedStores: string[];
  channels: Partial<Record<Channel, ChannelSummary>>;
  deals: Deal[];
}

const COLLECTORS: Array<{ store: Store; fetch: (now: Date) => Promise<Deal[]> }> = [
  { store: "Steam", fetch: () => fetchSteamDeals() },
  { store: "Epic", fetch: (now) => fetchEpicDeals(now) },
  { store: "Xbox", fetch: () => fetchXboxDeals() },
  { store: "Nintendo", fetch: () => fetchNintendoDeals() },
];

export function createHistoryStore(settings: Settings): HistoryStore {
  // Keep records well past the cooldown so the TTL never deletes one that still matters.
  if (settings.tableName) return new DynamoHistoryStore(settings.tableName, settings.repostCooldownDays + 30);
  return new FileHistoryStore(settings.historyFile);
}

const webhookFor = (settings: Settings, channel: Channel) =>
  channel === "pc" ? settings.webhookUrl : settings.consoleWebhookUrl;

export function createSnapshotStore(settings: Settings): SnapshotStore {
  return settings.tableName ? new DynamoSnapshotStore(settings.tableName) : new FileSnapshotStore(settings.snapshotFile);
}

/**
 * One full check: scrape every store → keep free games and >N% discounts → save the list for GET /deals →
 * drop anything posted within the cooldown → post PC and console deals to their own Discord channels
 * (each only if its webhook is set) → remember what was posted.
 *
 * `notify: false` is a dry run: it scrapes and returns the deals, and changes nothing.
 */
export async function runDealCheck(options: {
  notify: boolean;
  settings?: Settings;
  store?: HistoryStore;
  snapshots?: SnapshotStore;
  now?: Date;
}): Promise<RunSummary> {
  const settings = options.settings ?? loadSettings();
  const now = options.now ?? new Date();

  const summary: RunSummary = { found: 0, newDeals: 0, posted: 0, deferred: 0, failedStores: [], channels: {}, deals: [] };
  const { deals, failedStores } = await collectDeals(
    COLLECTORS.map(({ store, fetch }) => ({ store, fetch: () => fetch(now) })),
    settings.minDiscountPercent,
  );
  for (const failure of failedStores) logger.error(`Store failed (continuing with the others): ${failure}`);
  logger.info(`Found ${deals.length} qualifying deals (free or >${settings.minDiscountPercent}% off).`);
  Object.assign(summary, { found: deals.length, failedStores, deals });
  if (!options.notify) return summary;

  // Save the list the public API serves first, so the website updates even if Discord is down.
  const snapshots = options.snapshots ?? createSnapshotStore(settings);
  const failed = COLLECTORS.map(({ store }) => store).filter((store) => failedStores.some((f) => f.startsWith(`${store}:`)));
  await snapshots.save({
    updatedAt: now.toISOString(),
    deals: mergeSnapshot(deals, failed, failed.length ? await snapshots.get() : undefined, now),
    failedStores,
  });

  if (!settings.webhookUrl && !settings.consoleWebhookUrl) {
    logger.info("No Discord webhook is set (DISCORD_WEBHOOK_URL / DISCORD_CONSOLE_WEBHOOK_URL); nothing posted.");
    return summary;
  }
  const history = options.store ?? createHistoryStore(settings);
  const errors: string[] = [];
  // Channels are independent: a broken console webhook must not stop PC deals (and vice versa).
  for (const channel of ["pc", "console"] as const) {
    const webhookUrl = webhookFor(settings, channel);
    if (!webhookUrl) continue;
    const channelDeals = deals.filter((deal) => channelOf(deal.store) === channel);
    const result: ChannelSummary = { found: channelDeals.length, newDeals: 0, posted: 0, deferred: 0 };
    summary.channels[channel] = result;
    try {
      const fresh = selectNewDeals(channelDeals, await history.getRecords(channelDeals), now, settings.repostCooldownDays);
      const toPost = fresh.slice(0, settings.maxPostsPerRun);
      result.newDeals = fresh.length;
      result.deferred = fresh.length - toPost.length;
      await sendDealNotifications(webhookUrl, toPost, async (batch) => {
        await history.saveRecords(batch.map((deal) => toPostedRecord(deal, now)));
        result.posted += batch.length;
      }, now);
      logger.info(`[${channel}] posted ${result.posted}; ${channelDeals.length - fresh.length} already posted; ${result.deferred} deferred.`);
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
      errors.push(`${channel}: ${result.error}`);
      logger.error(`[${channel}] posting failed after ${result.posted} deal(s): ${result.error}`);
    }
    summary.newDeals += result.newDeals;
    summary.posted += result.posted;
    summary.deferred += result.deferred;
  }
  if (errors.length) throw new Error(`Discord posting failed — ${errors.join("; ")}`);
  return summary;
}

interface ApiResponse { statusCode: number; headers: Record<string, string>; body: string; }
interface HttpEvent { requestContext?: unknown; queryStringParameters?: Record<string, string | undefined> | null }

const isHttpEvent = (event: unknown): event is HttpEvent =>
  typeof event === "object" && event !== null && "requestContext" in event;

const STORES: Store[] = COLLECTORS.map(({ store }) => store);

const json = (statusCode: number, body: unknown, extraHeaders: Record<string, string> = {}): ApiResponse => ({
  statusCode,
  headers: { "content-type": "application/json; charset=utf-8", ...extraHeaders },
  body: JSON.stringify(body),
});

/** A deal as the public API returns it: the stored deal plus whether it is a PC or console game. */
export type ApiDeal = Deal & { type: Channel };

export interface DealFilters { stores?: Store[]; type?: Channel; free?: boolean }

const ALLOWED_PARAMS = ["type", "channel", "store", "free"];

/**
 * Reads the GET /deals query string:
 *   ?type=pc|console     PC games (Steam, Epic) or console games (Xbox, Nintendo). `channel` is an older alias.
 *   ?store=Steam,Xbox    one or more stores (case-insensitive)
 *   ?free=true|false     only free-to-keep games, or only discounted ones
 * Filters combine (AND). Returns an error message for anything invalid, so a typo never silently returns
 * the wrong list.
 */
export function parseFilters(query: Record<string, string | undefined>): DealFilters | string {
  const unknown = Object.keys(query).filter((key) => !ALLOWED_PARAMS.includes(key));
  if (unknown.length) return `Unknown parameter "${unknown[0]}". Use: type, store, free`;

  const filters: DealFilters = {};
  const typeValues = [query.type, query.channel].filter((value): value is string => value !== undefined)
    .map((value) => value.trim().toLowerCase());
  if (typeValues.length) {
    if (typeValues.some((value) => value !== "pc" && value !== "console")) return "type must be \"pc\" or \"console\"";
    if (new Set(typeValues).size > 1) return "type and channel disagree; send just type";
    filters.type = typeValues[0] as Channel;
  }
  if (query.store !== undefined) {
    const wanted = query.store.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
    const stores = STORES.filter((store) => wanted.includes(store.toLowerCase()));
    if (!wanted.length || stores.length !== new Set(wanted).size) return `Unknown store. Use one or more of: ${STORES.join(", ")}`;
    const mismatch = filters.type && stores.find((store) => channelOf(store) !== filters.type);
    if (mismatch) return `${mismatch} is a ${channelOf(mismatch)} store, so it never matches type=${filters.type}`;
    filters.stores = stores;
  }
  if (query.free !== undefined) {
    const free = query.free.trim().toLowerCase();
    if (free !== "true" && free !== "false") return "free must be \"true\" or \"false\"";
    filters.free = free === "true";
  }
  return filters;
}

export function applyFilters(deals: Deal[], filters: DealFilters): ApiDeal[] {
  return deals
    .map((deal): ApiDeal => ({ ...deal, type: channelOf(deal.store) }))
    .filter((deal) => (!filters.type || deal.type === filters.type)
      && (!filters.stores || filters.stores.includes(deal.store))
      && (filters.free === undefined || deal.isFree === filters.free));
}

/** Kept for callers that filter in one step; returns an error message for invalid input. */
export function filterDeals(deals: Deal[], query: Record<string, string | undefined>): ApiDeal[] | string {
  const filters = parseFilters(query);
  return typeof filters === "string" ? filters : applyFilters(deals, filters);
}

function countDeals(deals: ApiDeal[]) {
  return {
    total: deals.length,
    pc: deals.filter((deal) => deal.type === "pc").length,
    console: deals.filter((deal) => deal.type === "console").length,
    free: deals.filter((deal) => deal.isFree).length,
    byStore: Object.fromEntries(STORES.map((store) => [store, deals.filter((deal) => deal.store === store).length])),
  };
}

/**
 * Public GET /deals: serves the list saved by the last scheduled run (fast, and a busy website never
 * triggers store scraping). Only if nothing was saved yet — right after the first deploy — it checks the
 * stores once and saves the result. Never posts to Discord.
 */
export async function serveDeals(event: HttpEvent, options: { settings?: Settings; snapshots?: SnapshotStore; now?: Date } = {}): Promise<ApiResponse> {
  const settings = options.settings ?? loadSettings();
  const now = options.now ?? new Date();
  const snapshots = options.snapshots ?? createSnapshotStore(settings);
  try {
    let snapshot = await snapshots.get();
    if (!snapshot) {
      const result = await runDealCheck({ notify: false, settings, now });
      snapshot = { updatedAt: now.toISOString(), deals: result.deals, failedStores: result.failedStores };
      await snapshots.save(snapshot);
    }
    const filters = parseFilters(event.queryStringParameters ?? {});
    if (typeof filters === "string") return json(400, { status: "error", message: filters });
    const deals = applyFilters(liveDeals(snapshot.deals, now), filters);
    return json(200, {
      status: "ok",
      updatedAt: snapshot.updatedAt,
      filters,
      count: deals.length,
      counts: countDeals(deals),
      deals,
    }, {
      "cache-control": "public, max-age=300",
    });
  } catch (error) {
    // Details go to CloudWatch only; the public response stays generic.
    logger.error(`GET /deals failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    return json(503, { status: "error", message: "Deals are temporarily unavailable. Try again later." }, { "retry-after": "300" });
  }
}

/**
 * Lambda entry point.
 * - EventBridge schedule → full run: refresh the saved deal list and post to Discord. Errors are thrown so Lambda records a failure.
 * - GET /deals (public HTTP API) → the saved deal list as JSON; never posts to Discord.
 */
export async function handler(event?: unknown): Promise<ApiResponse | Omit<RunSummary, "deals">> {
  if (isHttpEvent(event)) return serveDeals(event);
  const { deals: _deals, ...result } = await runDealCheck({ notify: true });
  return result;
}
