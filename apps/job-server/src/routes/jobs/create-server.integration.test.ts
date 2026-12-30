import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test.skipIf(!process.env.STREAMYSTATS_TEST_DATABASE_URL)(
  "creating a server answers with its id and name",
  () => {
    // Isolate the module mock from the other suites
    const result = Bun.spawnSync(
      [
        process.execPath,
        fileURLToPath(new URL("./__tests__/create-server.ts", import.meta.url)),
      ],
      {
        env: {
          ...Bun.env,
          DATABASE_URL: Bun.env.STREAMYSTATS_TEST_DATABASE_URL,
        },
      },
    );
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  },
  30_000,
);
