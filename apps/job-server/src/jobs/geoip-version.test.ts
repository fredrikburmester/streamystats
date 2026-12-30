import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import geoip from "geoip-lite";

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), "utf8");

// The location data only changes with the package, and both images name its
// version themselves: once to install it and once in the path of the data.
test("both images have the locations of the version in the lockfile", () => {
  const locked = /"geoip-lite": \["geoip-lite@([\d.]+)"/.exec(read("bun.lock"))?.[1];
  if (!locked) throw new Error("geoip-lite is not in bun.lock");
  for (const file of ["Dockerfile.aio", "apps/job-server/Dockerfile"]) {
    const versions = [...read(file).matchAll(/geoip-lite@([\d.]+)/g)].map(([, version]) => version);
    expect({ file, versions }).toEqual({ file, versions: [locked, locked] });
  }
});

test("an address is looked up", () => {
  expect(geoip.lookup("8.8.8.8")?.country).toBe("US");
});
