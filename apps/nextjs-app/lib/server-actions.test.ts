import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

// Bun module mocks are global; run these in their own process.
test("actions refuse other servers and ordinary users, and scope to the session", () => {
  const result = Bun.spawnSync(
    [process.execPath, "lib/__tests__/server-actions-scenarios.ts"],
    { cwd: root },
  );
  expect(result.stderr.toString()).toBe("");
  expect(result.exitCode).toBe(0);
});

const GUARD =
  /\b(requireActionSession|requireActionAdmin|getScope|requireAdmin|isUserAdmin|getSession|getMe|canUpdateConnection)\(/;

// Reachable before signing in, or nothing to protect.
const OPEN = new Set([
  "login",
  "initiateQuickConnect",
  "loginWithQuickConnect",
  "logoutAction",
  "getJobDefaults",
]);

// Every export of a "use server" file can be called over HTTP by anyone who is
// signed in, so a query helper must never live in one without a check.
test("every exported server action checks who is asking", async () => {
  const unchecked: string[] = [];
  let actions = 0;

  for await (const file of new Bun.Glob(
    "{app,components,lib}/**/*.{ts,tsx}",
  ).scan(root)) {
    const source = await Bun.file(`${root}${file}`).text();
    if (!/^\s*["']use server["']/.test(source)) continue;

    const parts = source.split(
      /^export (?:default )?(?:async function|const) (\w+)/m,
    );
    for (let i = 1; i < parts.length; i += 2) {
      actions++;
      if (!OPEN.has(parts[i]) && !GUARD.test(parts[i + 1])) {
        unchecked.push(`${file}: ${parts[i]}`);
      }
    }
  }

  expect(actions).toBeGreaterThan(20);
  expect(unchecked).toEqual([]);
});
