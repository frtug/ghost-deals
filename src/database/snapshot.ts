import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import type { Deal, Store } from "../services/deals.js";
import type { DocumentSender } from "./dynamodb.js";

/** The latest full list of qualifying deals, written by every scheduled run and served by GET /deals. */
export interface DealsSnapshot {
  updatedAt: string;
  deals: Deal[];
  failedStores: string[];
}

export interface SnapshotStore {
  get(): Promise<DealsSnapshot | undefined>;
  save(snapshot: DealsSnapshot): Promise<void>;
}

/** Keeps the DynamoDB item far below its 400 KB limit (a deal is ~0.5 KB). */
export const MAX_SNAPSHOT_DEALS = 400;
const SNAPSHOT_KEY = "DEALS_SNAPSHOT";

const isSnapshot = (value: unknown): value is DealsSnapshot =>
  typeof value === "object" && value !== null
  && typeof (value as DealsSnapshot).updatedAt === "string" && Array.isArray((value as DealsSnapshot).deals);

/** Deals whose offer has already ended are never served, even from an old snapshot. */
export function liveDeals(deals: Deal[], now: Date): Deal[] {
  return deals.filter((deal) => !deal.endsAt || !(new Date(deal.endsAt).getTime() <= now.getTime()));
}

/**
 * Builds the next snapshot. If a store failed this run, its still-live deals from the previous
 * snapshot are kept, so a temporary outage does not empty that store on the website.
 */
export function mergeSnapshot(
  current: Deal[], failedStores: Store[], previous: DealsSnapshot | undefined, now: Date,
): Deal[] {
  const carried = liveDeals(previous?.deals ?? [], now).filter((deal) => failedStores.includes(deal.store));
  return [...current, ...carried].slice(0, MAX_SNAPSHOT_DEALS);
}

export class DynamoSnapshotStore implements SnapshotStore {
  constructor(
    private readonly tableName: string,
    private readonly client: DocumentSender = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    }),
  ) {}

  async get(): Promise<DealsSnapshot | undefined> {
    const response = await this.client.send(new GetCommand({ TableName: this.tableName, Key: { pk: SNAPSHOT_KEY } }));
    const item = response.Item as (DealsSnapshot & { pk: string }) | undefined;
    if (!isSnapshot(item)) return undefined;
    return { updatedAt: item.updatedAt, deals: item.deals, failedStores: item.failedStores ?? [] };
  }

  async save(snapshot: DealsSnapshot): Promise<void> {
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: { pk: SNAPSHOT_KEY, ...snapshot } }));
  }
}

export class FileSnapshotStore implements SnapshotStore {
  constructor(private readonly path: string) {}

  async get(): Promise<DealsSnapshot | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.path, "utf8"));
      return isSnapshot(parsed) ? parsed : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new Error(`Cannot read deals snapshot at ${this.path}: ${String(error)}`);
    }
  }

  async save(snapshot: DealsSnapshot): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const temporaryPath = `${this.path}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.path);
  }
}
