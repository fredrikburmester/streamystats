import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { isJellyfinId } from "./jellyfin-id";

test("GUIDs pass, with and without dashes", () => {
  expect(isJellyfinId("f27caa37e5142225cceded48f6553502")).toBe(true);
  expect(isJellyfinId("F27CAA37-E514-2225-CCED-ED48F6553502")).toBe(true);
});

test("anything that could change a URL is refused", () => {
  const id = "f27caa37e5142225cceded48f6553502";
  for (const value of [
    "",
    "..",
    "../../Users/Me",
    `${id}/..`,
    `../${id.slice(3)}`,
    `${id}?a=b`,
    `${id}#a`,
    `${id}\n`,
    `${id.slice(3)}%2f`,
    [id],
    null,
    undefined,
  ]) {
    expect([value, isJellyfinId(value)]).toEqual([value, false]);
  }
});

// Bun module mocks are global; run these in their own process.
test("image requests and marking as watched stay on the visitor's Jellyfin", () => {
  const result = Bun.spawnSync(
    [process.execPath, "lib/__tests__/jellyfin-request-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
