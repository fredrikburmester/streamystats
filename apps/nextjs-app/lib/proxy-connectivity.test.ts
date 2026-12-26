import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

// Bun module mocks are global; run the proxy scenarios in their own process.
test("an unreachable Jellyfin keeps the session and redirects to reconnect", () => {
  const result = Bun.spawnSync(
    [process.execPath, "lib/__tests__/proxy-connectivity-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
