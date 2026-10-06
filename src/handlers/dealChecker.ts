import { updateDealHistory } from "../database/dynamodb.js";
import { collectDealResults } from "../services/deals.js";
import { sendDealNotifications } from "../services/discord.js";
import { logger } from "../utils/logger.js";

interface ApiResponse {
  statusCode: number;
  headers: { "content-type": string };
  body: string;
}

export async function handler(): Promise<ApiResponse> {
  try {
    logger.info("🎮 Ghost Game Deals — checking Steam and Epic...");
    const { deals, failedStores } = await collectDealResults();
    const history = await updateDealHistory(deals, false);
    const steamCount = deals.filter((deal) => deal.store === "Steam").length;
    const epicCount = deals.filter((deal) => deal.store === "Epic").length;
    const reportDeals = [...history.added, ...history.changed];

    logger.info(`Steam: ${steamCount} deals | Epic: ${epicCount} free games | Total: ${deals.length}`);
    if (failedStores.length) logger.info(`Some stores failed; preserving the previous snapshot: ${failedStores.join("; ")}`);

    let notificationsSent = 0;
    if (reportDeals.length) {
      notificationsSent = await sendDealNotifications(reportDeals);
      if (notificationsSent) logger.info(`Posted ${notificationsSent} deal update(s) to Discord.`);
    }

    const webhookConfigured = Boolean(process.env.DISCORD_WEBHOOK_URL?.trim());
    const notificationsComplete = !webhookConfigured || notificationsSent === reportDeals.length;
    if (!failedStores.length && notificationsComplete) await updateDealHistory(deals, true);

    return {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        status: "ok",
        counts: { steam: steamCount, epic: epicCount, total: deals.length, added: history.added.length, changed: history.changed.length },
        failedStores,
        deals,
      }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`Deal check failed: ${message}`);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "error", message }),
    };
  }
}

// Run from `npm run dev` locally. Lambda invokes the exported handler per request.
if (!process.env.AWS_LAMBDA_FUNCTION_NAME) {
  void handler().then((response) => {
    logger.info(response.body);
    if (response.statusCode >= 500) process.exitCode = 1;
  });
}
