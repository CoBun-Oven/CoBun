/** Styles for the local OAuth response, including its pending and reduced-motion states. */
export const signInStyle = `
:root {
  color-scheme: light dark;
  --canvas: #fbfaf8;
  --ink: #26241f;
  --muted: #726c61;
  --brass: #b17b3c;
  --accent: #204f45;
  --error: #ab442e;
  --porcelain: linear-gradient(#fff, #fffcf6);
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #191816;
    --ink: #f8f4ed;
    --muted: #c1b6a7;
    --brass: #e9b46c;
    --accent: #9cccb6;
    --error: #ed9b89;
    --porcelain: linear-gradient(#3b3730, #2b2824);
  }
}
body {
  margin: 0;
  min-height: 100vh;
  min-height: 100svh;
  display: grid;
  place-items: center;
  color: var(--ink);
  background: var(--canvas);
  font: 14px/1.6 system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
}
main { width: min(460px, calc(100% - 32px)); text-align: center; padding: 20px 0 48px; }
.partners {
  width: min(166px, 60%);
  margin: 0 auto 20px;
  display: flex;
  align-items: center;
}
.tile {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 35%;
  aspect-ratio: 1;
  background: var(--porcelain);
  border-radius: 26%;
  box-shadow: 0 0 0 1px #8e5a2319, inset 0 1px 1px #ffffff25, 0 3px 4px #62370c0a, 0 10px 22px -7px #6b3b131a;
}
.tile img {
  flex: none;
  width: 58%;
  height: auto;
}
/* The macOS PNG includes its own transparent safe area. */
.tile .app-icon { width: 121%; margin-block: -10.5%; }
.tile.openai img { width: 100%; }
.tile.huggingface img { width: 76%; }
.join { flex: 1; display: flex; align-items: center; justify-content: center; gap: 5px; color: var(--brass); }
.join i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.join svg { display: none; width: 35%; transform: rotate(45deg); color: var(--accent); }
main:has(.connected) .join i, section:has(+section) { display: none; }
main:has(.connected) .join svg { display: block; }
main:has(.failed, .cancelled) .join { opacity: .4; }
section { min-height: 70px; }
h1 { font-size: clamp(16px, 4vw, 18px); line-height: 1.35; font-weight: 500; margin: 0; text-wrap: balance; }
.connected h1 { font-size: clamp(17px, 4.5vw, 18px); }
.failed h1 { color: var(--error); }
p { margin: 10px auto 0; color: var(--muted); text-wrap: balance; }
.return { display: flex; align-items: center; justify-content: center; gap: 4px; margin-top: 6px; color: var(--muted); font-size: 13px; }
a {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 40px;
  border-radius: 6px;
  text-decoration: none;
  color: var(--accent);
}
a:hover { color: var(--ink); }
a:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
@media (prefers-reduced-motion: no-preference) {
  @keyframes pulse { 50% { opacity: .26; transform: translateY(-3px); } }
  @keyframes link { from { opacity: 0; transform: scale(.6) rotate(15deg); } }
  @keyframes appear { from { opacity: 0; transform: translateY(4px); } }
  main:has(.pending:last-child) i { animation: pulse 1.2s ease-in-out infinite; }
  .join i:nth-child(2) { animation-delay: .14s; }
  .join i:last-of-type { animation-delay: .28s; }
  .join svg { animation: link .32s ease-out; }
  .connected { animation: appear .24s ease-out; }
}
@media (max-height: 440px) {
  main { padding-block: 12px; }
  .partners { max-width: 152px; margin-bottom: 16px; }
  section { min-height: 0; }
  .return { margin-top: 3px; }
}
`;
