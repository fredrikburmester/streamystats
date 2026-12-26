import { describe, expect, test } from "bun:test";
import { canUpdateConnection } from "./reconnect-access";

const admin = { id: "a", name: "admin", serverId: 1, isAdmin: true };
const base = {
  session: null,
  serverId: 1,
  storedApiKey: "stored-key",
  submittedApiKey: "other-key",
};

describe("canUpdateConnection", () => {
  test("refuses a caller with no session and another key", () => {
    expect(canUpdateConnection(base)).toBe(false);
  });

  test("refuses a non-admin and an admin of another server", () => {
    const user = { ...admin, isAdmin: false };
    const other = { ...admin, serverId: 2 };
    expect(canUpdateConnection({ ...base, session: user })).toBe(false);
    expect(canUpdateConnection({ ...base, session: other })).toBe(false);
  });

  test("refuses an empty key when none is stored", () => {
    expect(
      canUpdateConnection({ ...base, storedApiKey: "", submittedApiKey: "" }),
    ).toBe(false);
  });

  test("allows an admin of this server, or the stored key", () => {
    expect(canUpdateConnection({ ...base, session: admin })).toBe(true);
    expect(
      canUpdateConnection({ ...base, submittedApiKey: "stored-key" }),
    ).toBe(true);
  });
});
