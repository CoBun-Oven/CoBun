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

export const WEB_UI_CLIENT_THINKING_SCRIPT =
  `const renderOvenThinkSvg = ${renderOvenThinkSvg.toString()};\n`
  + `const createThinkingBlock = (text, open) => (${createThinkingBlock.toString()})(text, open, copy, renderOvenThinkSvg());\n`;
