import { expect, test } from "bun:test";
import { normalizeNextQueryParam } from "next/dist/server/web/utils";
import { hasRemoteMatch } from "next/dist/shared/lib/match-remote-pattern";
import nextConfig from "../next.config.mjs";
import { isJellyfinImageUrl } from "./jellyfin-image-url";

const id = "f27caa37e5142225cceded48f6553502";
const primary = `/Items/${id}/Images/Primary?fillHeight=300&tag=abc`;

const passesConfig = (imageUrl: string) =>
  hasRemoteMatch([], nextConfig.images.remotePatterns, new URL(imageUrl));

test("images of the configured server pass, at home addresses too", () => {
  for (const [url, internalUrl] of [
    ["https://jellyfin.example.com", null],
    ["https://example.com/jellyfin", null],
    ["http://192.168.1.10:8096", null],
    ["http://127.0.0.1:8096", null],
    ["http://[fd00::1]:8096", null],
    ["http://jellyfin:8096/", null],
    ["https://jellyfin.example.com", "http://172.17.0.2:8096"],
  ]) {
    const server = { url: url ?? "", internalUrl };
    for (const address of [url, internalUrl]) {
      if (!address) continue;
      for (const path of [
        primary,
        `/Items/${id}/Images/Backdrop/0`,
        `/UserImage?userId=${id}&quality=90`,
      ]) {
        const imageUrl = address + path;
        expect([imageUrl, isJellyfinImageUrl({ imageUrl, server })]).toEqual([
          imageUrl,
          true,
        ]);
        expect([imageUrl, passesConfig(imageUrl)]).toEqual([imageUrl, true]);
      }
    }
  }
});

test("other hosts, ports and protocols are refused", () => {
  const server = { url: "http://192.168.1.10:8096", internalUrl: null };
  for (const origin of [
    "http://192.168.1.11:8096",
    "http://192.168.1.10",
    "http://192.168.1.10:80",
    "https://192.168.1.10:8096",
    "http://192.168.1.10:8096@evil.example",
    "http://192.168.1.10:8096.evil.example",
  ]) {
    const imageUrl = origin + primary;
    expect([imageUrl, isJellyfinImageUrl({ imageUrl, server })]).toEqual([
      imageUrl,
      false,
    ]);
  }
});

test("other paths on the server are refused", () => {
  const server = { url: "http://jellyfin:8096/media", internalUrl: null };
  for (const path of [
    "",
    "/",
    "/System/Info",
    `/Items/${id}`,
    `/Items/${id}/Images/../../../System/Info`,
    `/Items/%2e%2e/System/Images/Primary`,
    `/Items/..%2fSystem/Images/Primary`,
    `/Items/${id}/Images/Primary/../../Download`,
    "/UserImage/../System/Info",
    "/../UserImage",
  ]) {
    const imageUrl = `http://jellyfin:8096/media${path}`;
    expect([imageUrl, isJellyfinImageUrl({ imageUrl, server })]).toEqual([
      imageUrl,
      false,
    ]);
  }
  for (const imageUrl of ["", "/icon.png", "//jellyfin:8096/media/UserImage"]) {
    expect(isJellyfinImageUrl({ imageUrl, server })).toBe(false);
  }
});

test("the optimizer itself refuses anything but image paths", () => {
  for (const path of ["/", "/image.png", "/System/Info", `/Items/${id}`]) {
    expect(passesConfig(`http://192.168.1.10:8096${path}`)).toBe(false);
  }
  expect(nextConfig.images.localPatterns).toEqual([]);
});

test("parameters that hide the address from the proxy are turned away", async () => {
  const { beforeFiles } = await nextConfig.rewrites();
  for (const key of ["nxtPurl", "nxtIurl"]) {
    expect(normalizeNextQueryParam(key)).toBe("url");
    expect(
      beforeFiles.some(
        ({ source, has }) => source === "/_next/image" && has[0].key === key,
      ),
    ).toBe(true);
  }
});
