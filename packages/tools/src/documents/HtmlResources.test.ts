import { expect, it } from "../../../../scripts/testing/support.mjs";
import { documentResources, previewResourcePaths } from "./HtmlResources.js";

it("extracts static HTML and CSS dependencies without executing scripts or following navigation", () => {
  expect(
    documentResources(
      `<link rel="stylesheet" href="style.css"><img src="photo.png" srcset="a.png 2x, b.png 3x">
  <style>body{background:url('x y.png')}</style><script src="./main.js">fetch("no")</script>
  <img src="https://example.org/q"><a href="no">link</a>`,
    ),
  ).toEqual(["style.css", "photo.png", "a.png", "b.png", "x y.png", "./main.js"]);
  expect(
    documentResources('@import "palette.css"; /*url(ignore)*/ p{src:url(../font.woff2)}', true),
  ).toEqual(["palette.css", "../font.woff2"]);
  expect(documentResources('<base href="https://example.org/"><img src="photo.png">')).toEqual([]);
});

it("keeps preview resources inside the granted URL without rewriting navigation, script text or external links", () => {
  const source =
    `<link href="/app.css"><script>let html='<img src="/example">'</script><img src=/image.png><a href="/nav">nav</a><img src="//host/p"><style>p{background:url('/bg.png')}</style>`;
  expect(previewResourcePaths(source, "demo/index.html")).toBe(
    source.replace('"/app.css"', '"../app.css"').replace("=/image.png", "=../image.png").replace(
      "'/bg.png'",
      "'../bg.png'",
    ),
  );
  const external = '<base href="https://example.org/">' + source;
  expect(previewResourcePaths(external, "index.html")).toBe(external);
  expect(
    previewResourcePaths('/*url(/a)*/ @import "/colors.css";p{background:url(/b)}', "style.css"),
  ).toBe('/*url(/a)*/ @import "./colors.css";p{background:url(./b)}');
});
