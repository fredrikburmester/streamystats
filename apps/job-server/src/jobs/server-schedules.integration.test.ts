import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test.skipIf(!process.env.STREAMYSTATS_TEST_DATABASE_URL)(
  "recurring jobs follow the creation and deletion of servers",
  async () => {
    // Isolate the module mock from the other suites
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL("./__tests__/server-schedules.ts", import.meta.url)),
      ],
      {
        env: {
          ...Bun.env,
          DATABASE_URL: Bun.env.STREAMYSTATS_TEST_DATABASE_URL,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({
      exitCode,
      stderr,
      output: stdout.includes("server schedules passed"),
    }).toEqual({ exitCode: 0, stderr: "", output: true });
  },
  45_000,
);
