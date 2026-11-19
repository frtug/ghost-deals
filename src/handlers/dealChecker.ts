import { loadSettings, type Settings } from "../config.js";
import { fetchEpicDeals } from "../collectors/epic.js";
import { fetchNintendoDeals } from "../collectors/nintendo.js";
import { fetchSteamDeals } from "../collectors/steam.js";
import { fetchXboxDeals } from "../collectors/xbox.js";
import { DynamoHistoryStore } from "../database/dynamodb.js";
import { selectNewDeals, toPostedRecord, type HistoryStore } from "../database/history.js";
import { FileHistoryStore } from "../database/localStore.js";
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

/**
 * One full check: scrape the stores → keep free games and >N% discounts → drop anything posted
 * within the cooldown → post PC deals and console deals to their own Discord channels → remember what was posted.
 *
 * When posting, only stores whose channel has a webhook are scraped. A preview (`notify: false`) scrapes everything.
 */
export async function runDealCheck(options: {
  notify: boolean;
  settings?: Settings;
  store?: HistoryStore;
  now?: Date;
}): Promise<RunSummary> {
  const settings = options.settings ?? loadSettings();
  const now = options.now ?? new Date();
  const collectors = options.notify
    ? COLLECTORS.filter(({ store }) => webhookFor(settings, channelOf(store)))
    : COLLECTORS;

  const summary: RunSummary = { found: 0, newDeals: 0, posted: 0, deferred: 0, failedStores: [], channels: {}, deals: [] };
  if (!collectors.length) {
    logger.info("No Discord webhook is set (DISCORD_WEBHOOK_URL / DISCORD_CONSOLE_WEBHOOK_URL); nothing to do.");
    return summary;
  }

  const { deals, failedStores } = await collectDeals(
    collectors.map(({ store, fetch }) => ({ store, fetch: () => fetch(now) })),
    settings.minDiscountPercent,
  );
  for (const failure of failedStores) logger.error(`Store failed (continuing with the others): ${failure}`);
  logger.info(`Found ${deals.length} qualifying deals (free or >${settings.minDiscountPercent}% off).`);
  Object.assign(summary, { found: deals.length, failedStores, deals });
  if (!options.notify) return summary;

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

const isHttpEvent = (event: unknown): boolean =>
  typeof event === "object" && event !== null && "requestContext" in event;

/**
 * Lambda entry point.
 * - EventBridge schedule → full run that posts to Discord. Errors are thrown so Lambda records a failure.
 * - GET /deals (HTTP API) → read-only preview of qualifying deals; never posts to Discord.
 */
export async function handler(event?: unknown): Promise<ApiResponse | Omit<RunSummary, "deals">> {
  if (!isHttpEvent(event)) {
    const { deals: _deals, ...result } = await runDealCheck({ notify: true });
    return result;
  }
  try {
    const result = await runDealCheck({ notify: false });
    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "ok", count: result.found, failedStores: result.failedStores, deals: result.deals }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`Deal check failed: ${message}`);
    return { statusCode: 500, headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "error", message }) };
  }
}
