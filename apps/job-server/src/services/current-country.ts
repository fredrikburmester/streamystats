import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Reader, type CountryResponse } from "mmdb-lib";

export const COUNTRY_DB_PATH =
  process.env.COUNTRY_DB_PATH ??
  fileURLToPath(new URL("../../data/dbip-country.mmdb", import.meta.url));

let reader: Reader<CountryResponse> | null | undefined;

function getReader(): Reader<CountryResponse> | null {
  if (reader === undefined) {
    try {
      reader = new Reader<CountryResponse>(readFileSync(COUNTRY_DB_PATH));
    } catch (error) {
      reader = null;
      console.warn(
        `[geolocation] action=no-country-file path=${COUNTRY_DB_PATH} error=${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  return reader;
}

/**
 * The country an address is in now, or null when it isn't known.
 *
 * geoip-lite's data is as old as its latest release, and blocks of addresses
 * move between countries meanwhile. The file behind this one is downloaded when
 * the image is built.
 */
export function getCurrentCountry(ip: string): string | null {
  try {
    return getReader()?.get(ip)?.country?.iso_code ?? null;
  } catch {
    // The reader throws on what isn't an address
    return null;
  }
}
