import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

// Bun module mocks are global; run the proxy scenarios in their own process.
test("prefetch requests reuse the token cache and are checked against Jellyfin on a miss", () => {
  const result = Bun.spawnSync(
    [process.execPath, "lib/__tests__/proxy-token-cache-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
