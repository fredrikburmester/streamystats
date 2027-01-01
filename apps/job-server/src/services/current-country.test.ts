import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { COUNTRY_DB_PATH, getCurrentCountry } from "./current-country";
import { geolocateIp, withCurrentCountry } from "./geolocation";

const vienna = {
  countryCode: "AT",
  country: "Austria",
  region: "9",
  city: "Vienna",
  latitude: 48.2,
  longitude: 16.4,
  timezone: "Europe/Vienna",
};

describe("withCurrentCountry", () => {
  test("keeps the location when the country is the same or not known", () => {
    expect(withCurrentCountry(vienna, "AT")).toEqual(vienna);
    expect(withCurrentCountry(vienna, null)).toEqual(vienna);
  });

  test("drops the old place when the address moved to another country", () => {
    expect(withCurrentCountry(vienna, "SE")).toEqual({
      countryCode: "SE",
      country: "Sweden",
      region: null,
      city: null,
      latitude: null,
      longitude: null,
      timezone: null,
    });
  });
});

describe.skipIf(!existsSync(COUNTRY_DB_PATH))("with the country file", () => {
  test("what isn't an address has no country", () => {
    expect(getCurrentCountry("8.8.8.8")).toBe("US");
    expect(getCurrentCountry("unknown")).toBeNull();
  });

  test("a Swedish block that geoip-lite has in Austria is in Sweden", () => {
    expect(geolocateIp("90.129.192.1").geo.countryCode).toBe("SE");
  });
});
