import "dotenv/config";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { Deal } from "../services/deals.js";

export interface DealChanges { added: Deal[]; changed: Deal[]; }
const snapshotPath = resolve(process.env.DEALS_FILE ?? "data/deals.json");

async function readSnapshot(): Promise<Deal[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(snapshotPath, "utf8"));
    if (!Array.isArray(parsed)) throw new Error("Snapshot must contain a JSON array");
    return parsed as Deal[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`Cannot read deal history at ${snapshotPath}: ${String(error)}`);
  }
}

function key(deal: Deal): string { return `${deal.store}:${deal.id}`; }
function hasChanged(oldDeal: Deal, newDeal: Deal): boolean {
  const detailsChanged = ["title", "url", "discountPercent", "isFree", "startsAt", "endsAt"]
    .some((field) => oldDeal[field as keyof Deal] !== newDeal[field as keyof Deal]);
  // Before dual-currency support, stored prices were USD. Recognize those as
  // the new USD fields during the one-time snapshot migration.
  const saleChanged = oldDeal.salePriceUSD !== undefined
    ? oldDeal.salePriceUSD !== newDeal.salePriceUSD
    : oldDeal.salePrice !== newDeal.salePriceUSD;
  const regularChanged = oldDeal.regularPriceUSD !== undefined
    ? oldDeal.regularPriceUSD !== newDeal.regularPriceUSD
    : oldDeal.regularPrice !== newDeal.regularPriceUSD;
  return detailsChanged || saleChanged || regularChanged;
}

export async function updateDealHistory(current: Deal[], saveSnapshot = true): Promise<DealChanges> {
  const previous = await readSnapshot();
  const previousByKey = new Map(previous.map((deal) => [key(deal), deal]));
  const added: Deal[] = [];
  const changed: Deal[] = [];
  for (const deal of current) {
    const oldDeal = previousByKey.get(key(deal));
    if (!oldDeal) added.push(deal);
    else if (hasChanged(oldDeal, deal)) changed.push(deal);
  }
  if (saveSnapshot) {
    await mkdir(dirname(snapshotPath), { recursive: true });
    const temporaryPath = `${snapshotPath}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    await rename(temporaryPath, snapshotPath);
  }
  return { added, changed };
}
