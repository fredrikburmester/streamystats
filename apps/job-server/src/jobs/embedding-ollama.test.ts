import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("Ollama embeddings stop after repeated failures and allow recovery", () => {
  // Isolate database and provider mocks, as with job-logger.test.ts.
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--preload",
      fileURLToPath(new URL("./__tests__/embedding-ollama-mocks.ts", import.meta.url)),
      fileURLToPath(new URL("./__tests__/embedding-ollama.ts", import.meta.url)),
    ],
    { timeout: 30_000 }
  );
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  expect(result.exitCode).toBe(0);
}, 35_000);
