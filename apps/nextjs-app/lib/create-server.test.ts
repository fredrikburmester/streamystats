import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

// Bun module mocks are global; run these in their own process.
test("setup passes both URLs on to the job server", () => {
  const result = Bun.spawnSync(
    [process.execPath, "lib/__tests__/create-server-scenarios.ts"],
    { cwd: fileURLToPath(new URL("../", import.meta.url)) },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
