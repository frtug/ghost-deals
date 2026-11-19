// Local runner: `npm run dev` (posts to Discord if DISCORD_WEBHOOK_URL is set)
// or `npm run dev -- --dry-run` (only prints what qualifies).
import "dotenv/config";
import { runDealCheck } from "./handlers/dealChecker.js";
import { logger } from "./utils/logger.js";

const dryRun = process.argv.includes("--dry-run");

runDealCheck({ notify: !dryRun })
  .then((summary) => {
    for (const deal of summary.deals) {
      logger.info(`${deal.isFree ? "FREE " : `-${deal.discountPercent}%`.padEnd(5)} [${deal.store}] ${deal.title}  ${deal.salePrice ?? deal.salePriceUSD ?? ""}`);
    }
    logger.info(JSON.stringify({ ...summary, deals: summary.deals.length }));
  })
  .catch((error: unknown) => {
    logger.error(error instanceof Error ? error.stack ?? error.message : String(error));
    process.exitCode = 1;
  });
