import { expect, test } from "bun:test";
import { extractInfoFromServerReferenceId } from "next/dist/shared/lib/server-reference-info";
import { isAllowedServerFunctionRequest } from "./server-action-request";

const rest = "003537be8f56cc1082be789bc1ac046fe99c5e22";

test("only server action IDs pass, by the same marker Next.js uses", () => {
  for (let byte = 0; byte < 256; byte++) {
    const actionId = byte.toString(16).padStart(2, "0") + rest;
    expect(isAllowedServerFunctionRequest({ method: "POST", actionId })).toBe(
      extractInfoFromServerReferenceId(actionId).type === "server-action",
    );
  }
});

test("malformed IDs are refused", () => {
  for (const actionId of ["", "40", ` 40${rest}`, `40${rest}, c0${rest}`]) {
    expect(isAllowedServerFunctionRequest({ method: "POST", actionId })).toBe(
      false,
    );
  }
});

test("a page takes no POST without an action ID, and any GET", () => {
  expect(
    isAllowedServerFunctionRequest({ method: "POST", actionId: null }),
  ).toBe(false);
  expect(
    isAllowedServerFunctionRequest({ method: "GET", actionId: null }),
  ).toBe(true);
});
