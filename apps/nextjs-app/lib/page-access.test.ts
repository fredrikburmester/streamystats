import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// Bun module mocks are global; run these in their own process.
test("ordinary users can't open other people's pages", () => {
  const result = Bun.spawnSync(
    [process.execPath, "lib/__tests__/page-access-scenarios.ts"],
    { cwd: root },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});

test("pages with other people's data check the visitor before any query", async () => {
  const pages = {
    users: "requirePageAdmin",
    "users/[userId]": "requirePageSelfOrAdmin",
    "users/[userId]/fingerprint": "requirePageSelfOrAdmin",
    "users/[userId]/security": "requirePageAdmin",
    activities: "requirePageAdmin",
    history: "requirePageAdmin",
    "dashboard/security/map": "requirePageAdmin",
    "dashboard/security/anomalies": "requirePageAdmin",
  };

  for (const [page, guard] of Object.entries(pages)) {
    const source = await Bun.file(
      `${root}app/(app)/servers/[id]/(auth)/${page}/page.tsx`,
    ).text();
    const calls = [...source.matchAll(/\b(get[A-Z]\w+|requirePage\w+)\(/g)].map(
      (match) => match[1],
    );
    expect([page, ...calls.slice(0, 2)]).toEqual([page, "getServer", guard]);
  }
});
