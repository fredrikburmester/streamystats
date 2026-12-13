import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("job results keep one row per job id with its final state", () => {
  // Isolate module mocks from the other suites that replace the database module.
  const result = Bun.spawnSync([
    process.execPath,
    fileURLToPath(new URL("./__tests__/job-logger.ts", import.meta.url)),
  ]);
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});
