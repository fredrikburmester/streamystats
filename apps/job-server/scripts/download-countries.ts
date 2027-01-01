import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { gunzipSync } from "node:zlib";
import { Reader, type CountryResponse } from "mmdb-lib";
import { COUNTRY_DB_PATH } from "../src/services/current-country";

const ATTEMPTS = 3;

// A new file is published during the first days of a month, so the month before
// is the newest one until then.
function monthsToTry(now: Date): string[] {
  return [0, 1].map((back) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))
      .toISOString()
      .slice(0, 7)
  );
}

async function download(month: string): Promise<Buffer | null> {
  const url = `https://download.db-ip.com/free/dbip-country-lite-${month}.mmdb.gz`;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return gunzipSync(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(`[countries] month=${month} attempt=${attempt}`, error);
      if (attempt < ATTEMPTS) await Bun.sleep(attempt * 2_000);
    }
  }
  return null;
}

async function main(): Promise<void> {
  for (const month of monthsToTry(new Date())) {
    const data = await download(month);
    if (!data) continue;
    if (new Reader<CountryResponse>(data).get("8.8.8.8")?.country?.iso_code !== "US") {
      throw new Error(`The country file of ${month} can't be read`);
    }
    await mkdir(dirname(COUNTRY_DB_PATH), { recursive: true });
    await writeFile(COUNTRY_DB_PATH, data);
    console.log(`[countries] month=${month} path=${COUNTRY_DB_PATH}`);
    return;
  }
  throw new Error("No country file could be downloaded from DB-IP");
}

await main();
