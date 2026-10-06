import "dotenv/config";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { Deal } from "../services/deals.js";
import type { DealChanges } from "./localStore.js";

const tableName = process.env.DEALS_TABLE_NAME?.trim();
const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

function compareDeals(previous: Deal[], current: Deal[]): DealChanges {
  const previousByKey = new Map(previous.map((deal) => [`${deal.store}:${deal.id}`, deal]));
  const added: Deal[] = [];
  const changed: Deal[] = [];
  for (const deal of current) {
    const oldDeal = previousByKey.get(`${deal.store}:${deal.id}`);
    if (!oldDeal) {
      added.push(deal);
      continue;
    }
    const detailsChanged = ["title", "url", "discountPercent", "isFree", "startsAt", "endsAt"]
      .some((field) => oldDeal[field as keyof Deal] !== deal[field as keyof Deal]);
    const saleChanged = oldDeal.salePriceUSD !== undefined
      ? oldDeal.salePriceUSD !== deal.salePriceUSD
      : oldDeal.salePrice !== deal.salePriceUSD;
    const regularChanged = oldDeal.regularPriceUSD !== undefined
      ? oldDeal.regularPriceUSD !== deal.regularPriceUSD
      : oldDeal.regularPrice !== deal.regularPriceUSD;
    if (detailsChanged || saleChanged || regularChanged) changed.push(deal);
  }
  return { added, changed };
}

export async function updateDealHistory(current: Deal[], saveSnapshot = true): Promise<DealChanges> {
  if (!tableName) {
    const { updateDealHistory: updateLocalHistory } = await import("./localStore.js");
    return updateLocalHistory(current, saveSnapshot);
  }

  const response = await client.send(new GetCommand({
    TableName: tableName,
    Key: { pk: "CURRENT_SNAPSHOT" },
    ConsistentRead: true,
  }));
  const previous = Array.isArray(response.Item?.deals) ? response.Item.deals as Deal[] : [];
  const changes = compareDeals(previous, current);

  if (saveSnapshot) {
    await client.send(new PutCommand({
      TableName: tableName,
      Item: { pk: "CURRENT_SNAPSHOT", deals: current, updatedAt: new Date().toISOString() },
    }));
  }
  return changes;
}
