import { resolve } from "node:path";

export interface Settings {
  /** A paid game must be discounted by strictly more than this percentage. */
  minDiscountPercent: number;
  /** A game that was already posted is not posted again for this many days (unless it turns free). */
  repostCooldownDays: number;
  /** Upper bound on Discord posts per channel per run; leftovers are posted on the next run. */
  maxPostsPerRun: number;
  /** Discord webhook for PC deals (Steam, Epic). */
  webhookUrl?: string;
  /** Discord webhook for console deals (Xbox, Nintendo). */
  consoleWebhookUrl?: string;
  /** DynamoDB table for posted history. When unset, a local JSON file is used. */
  tableName?: string;
  historyFile: string;
  /** Local file for the latest deal list served by GET /deals (DynamoDB is used when tableName is set). */
  snapshotFile: string;
}

function intFromEnv(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid setting "${value}": expected an integer between ${min} and ${max}`);
  }
  return parsed;
}

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  return {
    minDiscountPercent: intFromEnv(env.MIN_DISCOUNT_PERCENT, 60, 0, 99),
    repostCooldownDays: intFromEnv(env.REPOST_COOLDOWN_DAYS, 30, 1, 365),
    maxPostsPerRun: intFromEnv(env.MAX_POSTS_PER_RUN, 25, 1, 100),
    webhookUrl: env.DISCORD_WEBHOOK_URL?.trim() || undefined,
    consoleWebhookUrl: env.DISCORD_CONSOLE_WEBHOOK_URL?.trim() || undefined,
    tableName: env.DEALS_TABLE_NAME?.trim() || undefined,
    historyFile: resolve(env.DEALS_FILE?.trim() || "data/posted-deals.json"),
    snapshotFile: resolve(env.DEALS_SNAPSHOT_FILE?.trim() || "data/deals-snapshot.json"),
  };
}

export const USER_AGENT = "GhostGameDeals/1.0 (+discord deal bot)";
export const HTTP_TIMEOUT_MS = 15_000;
