/** Both workspace dividers keep the original grab offset and a local highlight. */
export function bindWorkspaceDivider(
  handle: HTMLElement,
  container: HTMLElement,
  resizingClass: string,
  move: (x: number) => void,
  commit?: () => void,
) {
  let drag: { id: number; offset: number } | null = null;

  function highlight(event: PointerEvent) {
    handle.style.setProperty("--divider-y", Math.round(event.offsetY) + "px");
  }

  handle.addEventListener("pointerenter", highlight);
  handle.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const bounds = handle.getBoundingClientRect();
    handle.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, offset: event.clientX - (bounds.left + bounds.width / 2) };
    handle.classList.add("is-dragging");
    container.classList.add(resizingClass);
    highlight(event);
  });
  handle.addEventListener("pointermove", event => {
    if (drag && drag.id !== event.pointerId) return;
    highlight(event);
    if (drag) move(event.clientX - drag.offset);
  });
  const finish = (event: PointerEvent) => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    handle.classList.remove("is-dragging");
    container.classList.remove(resizingClass);
    commit?.();
  };
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("lostpointercapture", finish);
}
