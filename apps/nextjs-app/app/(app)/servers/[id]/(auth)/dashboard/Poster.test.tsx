import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ServerPublic } from "@/lib/types";
import { Poster } from "./Poster";

const server = { url: "http://jellyfin.invalid" } as unknown as ServerPublic;
const render = (type: string, primaryImageTag?: string) =>
  renderToStaticMarkup(
    <Poster
      item={{ id: "item", name: "Name", type, primaryImageTag }}
      server={server}
    />,
  );

test("music is square and has a music icon, films and episodes keep theirs", () => {
  for (const type of ["Audio", "MusicAlbum", "MusicArtist"]) {
    expect(render(type, "tag")).toContain("aspect-ratio:1/1");
    expect(render(type)).toContain("aspect-ratio:1/1");
    expect(render(type)).toContain("lucide-music");
    expect(render(type)).not.toContain("lucide-tv");
  }
  expect(render("Movie", "tag")).toContain("aspect-ratio:0.71");
  expect(render("Movie")).toContain("lucide-film");
  expect(render("Series", "tag")).toContain("aspect-ratio:0.71");
  expect(render("Episode", "tag")).toContain("aspect-ratio:16/9");
  expect(render("Episode")).toContain("lucide-tv");
});
