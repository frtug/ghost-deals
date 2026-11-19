import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { dedupeKey, type Deal } from "../services/deals.js";
import type { HistoryStore, PostedRecord } from "./history.js";

/** Anything with the DocumentClient's `send` — lets tests pass a fake. */
export interface DocumentSender { send(command: unknown): Promise<any>; }

const PREFIX = "POSTED#";
/** Item written by the previous version of this bot (one big snapshot). Read once for migration. */
const LEGACY_SNAPSHOT_KEY = "CURRENT_SNAPSHOT";
const BATCH_GET_LIMIT = 100;
const MAX_BATCH_ATTEMPTS = 5;

/**
 * Production history: one DynamoDB item per posted game (`pk = POSTED#<title key>`),
 * expired automatically through the table's `ttl` attribute.
 */
export class DynamoHistoryStore implements HistoryStore {
  constructor(
    private readonly tableName: string,
    private readonly retentionDays: number,
    private readonly client: DocumentSender = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    }),
  ) {}

  async getRecords(deals: Deal[]): Promise<Map<string, PostedRecord>> {
    const keys = [...new Set(deals.map((deal) => dedupeKey(deal)))];
    const result = new Map<string, PostedRecord>();

    for (let start = 0; start < keys.length; start += BATCH_GET_LIMIT) {
      let pending: Record<string, any> | undefined = {
        [this.tableName]: { Keys: keys.slice(start, start + BATCH_GET_LIMIT).map((key) => ({ pk: PREFIX + key })), ConsistentRead: true },
      };
      for (let attempt = 0; pending && Object.keys(pending).length; attempt++) {
        if (attempt >= MAX_BATCH_ATTEMPTS) throw new Error("DynamoDB kept returning unprocessed keys");
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt));
        const response: any = await this.client.send(new BatchGetCommand({ RequestItems: pending }));
        for (const item of response.Responses?.[this.tableName] ?? []) {
          const { pk: _pk, ttl: _ttl, ...record } = item;
          result.set(record.key, record as PostedRecord);
        }
        pending = response.UnprocessedKeys;
      }
    }

    await this.migrateLegacySnapshot(deals, result);
    return result;
  }

  /**
   * The old version stored every posted deal in one CURRENT_SNAPSHOT item. Treat those as already
   * posted so upgrading the bot does not re-announce everything in Discord.
   */
  private async migrateLegacySnapshot(deals: Deal[], result: Map<string, PostedRecord>): Promise<void> {
    const missing = deals.filter((deal) => !result.has(dedupeKey(deal)));
    if (!missing.length) return;
    const response: any = await this.client.send(new GetCommand({ TableName: this.tableName, Key: { pk: LEGACY_SNAPSHOT_KEY } }));
    const legacyDeals: Deal[] = Array.isArray(response.Item?.deals) ? response.Item.deals : [];
    if (!legacyDeals.length) return;
    const postedAt = typeof response.Item.updatedAt === "string" ? response.Item.updatedAt : new Date().toISOString();
    const legacyByStoreId = new Map(legacyDeals.map((deal) => [`${deal.store}:${deal.id}`, deal]));
    const migrated: PostedRecord[] = [];
    for (const deal of missing) {
      const legacy = legacyByStoreId.get(`${deal.store}:${deal.id}`);
      if (!legacy) continue;
      const record: PostedRecord = {
        key: dedupeKey(deal), store: deal.store, id: deal.id, title: deal.title, postedAt,
        isFree: Boolean(legacy.isFree), discountPercent: Number(legacy.discountPercent) || 0,
      };
      result.set(record.key, record);
      migrated.push(record);
    }
    await this.saveRecords(migrated);
  }

  async saveRecords(records: PostedRecord[]): Promise<void> {
    await Promise.all(records.map((record) => this.client.send(new PutCommand({
      TableName: this.tableName,
      Item: {
        pk: PREFIX + record.key,
        ...record,
        ttl: Math.floor(new Date(record.postedAt).getTime() / 1000) + this.retentionDays * 86_400,
      },
    }))));
  }
}
