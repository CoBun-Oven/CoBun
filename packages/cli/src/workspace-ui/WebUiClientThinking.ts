/** Render the warm CoBun oven indicator used while waiting, thinking, and in collapsed reasoning headers. */
function renderOvenThinkSvg() {
  return (
    '<svg class="oven-think-svg" width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">'
    + '<rect class="oven-shell" x="3.5" y="4" width="17" height="16" rx="3"/>'
    + '<line class="oven-bar" x1="3.5" y1="8.5" x2="20.5" y2="8.5"/>'
    + '<circle class="oven-knob" cx="7.2" cy="6.25" r="0.85"/>'
    + '<circle class="oven-knob" cx="10.2" cy="6.25" r="0.85"/>'
    + '<circle class="oven-lamp" cx="16.8" cy="6.25" r="1"/>'
    + '<rect class="oven-window" x="6.5" y="11" width="11" height="6.5" rx="1.4"/>'
    + '<path class="oven-bun" d="M8.8 16.5c0-1.9 1.3-3.1 3.2-3.1s3.2 1.2 3.2 3.1Z"/>'
    + "</svg>"
  );
}

/** Present an expandable reasoning block with the live oven indicator. */
function createThinkingBlock(
  text: string,
  open: boolean,
  copy: { reasoning: string; thinking: string },
  ovenSvg: string,
) {
  const details = document.createElement("details");
  details.className = "thinking-block";
  details.open = Boolean(open);
  const summary = document.createElement("summary");
  summary.innerHTML = ovenSvg + '<span class="thinking-label"></span>';
  const label = summary.querySelector(".thinking-label");
  if (label) label.textContent = copy.reasoning;
  const body = document.createElement("div");
  body.className = "thinking-body";
  if (text) {
    body.textContent = text;
  } else {
    body.textContent = copy.thinking;
    body.dataset.placeholder = "true";
  }
  details.append(summary, body);
  return { root: details, body };
}

/** Append streaming reasoning into a persistent Text node without resetting scroll position. */
export function appendThinkingText(
  body: HTMLElement,
  chunk: string,
  separator = false,
) {
  if (!chunk) return;
  const wasPlaceholder = Boolean(body.dataset?.placeholder);
  if (wasPlaceholder) {
    delete body.dataset.placeholder;
    body.textContent = "";
  }
  const scrollHeight = body.scrollHeight || 0;
  const clientHeight = body.clientHeight || 0;
  const prevTop = body.scrollTop || 0;
  const canScroll = scrollHeight > clientHeight + 2;
  const nearBottom = !canScroll || scrollHeight - prevTop - clientHeight <= 28;
  const prefix = !wasPlaceholder && separator && body.textContent ? "\n\n" : "";
  const text = prefix + chunk;
  const existing = body.firstChild;
  if (existing && existing.nodeType === 3 && body.childNodes.length === 1) {
    (existing as Text).appendData(text);
  } else {
    body.append(document.createTextNode(text));
  }
  if (nearBottom) {
    body.scrollTop = body.scrollHeight;
  } else if (body.scrollTop !== prevTop) {
    body.scrollTop = prevTop;
  }
}

export const WEB_UI_CLIENT_THINKING_SCRIPT =
  `const renderOvenThinkSvg = ${renderOvenThinkSvg.toString()};\n`
  + `const createThinkingBlock = (text, open) => (${createThinkingBlock.toString()})(text, open, copy, renderOvenThinkSvg());\n`
  + `const appendThinkingText = ${appendThinkingText.toString()};\n`;
