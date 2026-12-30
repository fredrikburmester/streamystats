import { describe, expect, test } from "bun:test";
import { withPublicHost } from "./public-url";

const forwardedHost = (
  headers: Record<string, string>,
  publicUrl: string | undefined,
) =>
  withPublicHost({ headers: new Headers(headers), publicUrl }).get(
    "x-forwarded-host",
  );

describe("withPublicHost", () => {
  const inner = {
    origin: "https://stats.example.com",
    host: "app:3000",
    "x-forwarded-host": "192.168.1.2:3009",
  };

  test("takes the public address for pages opened there", () => {
    expect(forwardedHost(inner, "https://stats.example.com")).toBe(
      "stats.example.com",
    );
    expect(forwardedHost(inner, " https://Stats.example.com/base/ ")).toBe(
      "stats.example.com",
    );
    expect(
      forwardedHost(
        { ...inner, origin: "https://stats.example.com:8443" },
        "https://stats.example.com:8443",
      ),
    ).toBe("stats.example.com:8443");
  });

  test("changes nothing for any other origin", () => {
    for (const origin of [
      "https://evil.example",
      "https://stats.example.com.evil.example",
      "https://sub.stats.example.com",
      "https://stats.example.com:8443",
      "http://stats.example.com",
      "null",
    ]) {
      expect(
        forwardedHost({ ...inner, origin }, "https://stats.example.com"),
      ).toBe("192.168.1.2:3009");
    }
    const { origin: _origin, ...noOrigin } = inner;
    expect(forwardedHost(noOrigin, "https://stats.example.com")).toBe(
      "192.168.1.2:3009",
    );
  });

  test("changes nothing without a usable setting", () => {
    for (const publicUrl of [
      undefined,
      "",
      "stats.example.com",
      "*",
      "file:///stats",
    ]) {
      expect(forwardedHost(inner, publicUrl)).toBe("192.168.1.2:3009");
    }
  });
});
