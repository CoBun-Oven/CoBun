/** Render a masked workspace snapshot without granting it a URL, scripts or network access. */
export function workspaceDocument(path: string, text: string, failed: () => void): HTMLElement {
  if (/\.svg$/i.test(path)) {
    const image = document.createElement("img");
    image.alt = path;
    image.onerror = failed;
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(text);
    return image;
  }

  const frame = document.createElement("iframe");
  frame.title = path;
  frame.setAttribute("sandbox", "");
  frame.referrerPolicy = "no-referrer";
  // Parse only in an inert template. Never adopt workspace nodes into the app.
  const template = document.implementation.createHTMLDocument().createElement("template");
  template.innerHTML = text;
  const nonce = document.querySelector<HTMLLinkElement>("link[nonce]")?.nonce;
  const safe =
    /^(?:id|class|title|alt|lang|dir|width|height|colspan|rowspan|open|role|aria-label)$/;
  for (const element of template.content.querySelectorAll("*")) {
    if (
      element.namespaceURI !== "http://www.w3.org/1999/xhtml"
      || /^(?:script|link|meta|base|embed|iframe|object|template|noscript|noembed|noframes|xmp|plaintext|portal|frame|frameset|fencedframe)$/i
        .test(element.localName)
    ) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      if (safe.test(attr.name)) continue;
      if (
        element.localName === "img" && attr.name === "src"
        && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(attr.value)
      ) continue;
      element.removeAttribute(attr.name);
    }
    if (nonce && element.localName === "style") element.setAttribute("nonce", nonce);
  }
  const policy =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  frame.srcdoc =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'
    + policy + '">' + template.innerHTML;
  return frame;
}
