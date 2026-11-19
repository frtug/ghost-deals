import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { dedupeKey, type Deal } from "../services/deals.js";
import type { HistoryStore, PostedRecord } from "./history.js";

/** Local development history: a JSON file of posted games. */
export class FileHistoryStore implements HistoryStore {
  constructor(private readonly path: string) {}

  private async readAll(): Promise<Record<string, PostedRecord>> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.path, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed as Record<string, PostedRecord>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new Error(`Cannot read posted history at ${this.path}: ${String(error)}`);
    }
  }

  async getRecords(deals: Deal[]): Promise<Map<string, PostedRecord>> {
    const all = await this.readAll();
    const result = new Map<string, PostedRecord>();
    for (const deal of deals) {
      const record = all[dedupeKey(deal)];
      if (record) result.set(record.key, record);
    }
    return result;
  }

  async saveRecords(records: PostedRecord[]): Promise<void> {
    if (!records.length) return;
    const all = await this.readAll();
    for (const record of records) all[record.key] = record;
    await mkdir(dirname(this.path), { recursive: true });
    const temporaryPath = `${this.path}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(all, null, 2)}\n`, "utf8");
    await rename(temporaryPath, this.path);
  }
}
