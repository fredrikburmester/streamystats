import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test.skipIf(!process.env.STREAMYSTATS_TEST_DATABASE_URL)(
  "jobs cut off by a restart don't stay active",
  async () => {
    // A process of its own, as it closes the shared database connection
    const child = Bun.spawn(
      [
        process.execPath,
        fileURLToPath(new URL("./__tests__/interrupted-jobs.ts", import.meta.url)),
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
      passed: stdout.includes("interrupted jobs passed"),
      stderr: exitCode === 0 ? "" : stderr,
    }).toEqual({ exitCode: 0, passed: true, stderr: "" });
  },
  45_000,
);
