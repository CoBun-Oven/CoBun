import type { DeskControls } from "./WorkbenchDesk.js";

/** Inline playback for generated media. Keep native controls in standalone documents. */
export function inlineVideo(
  video: HTMLVideoElement,
  { node, t }: Pick<DeskControls, "node" | "t">,
) {
  const player = node("div", null, "desk-player");
  const controls = node("div", null, "player-controls");
  const play = t("Play", "播放", "播放");
  const pause = t("Pause", "暂停", "暫停");
  function control(label: string, d: string, run: () => void) {
    const b = node("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>';
    b.onclick = run;
    return b;
  }
  let timer = 0;
  let scrubbing = false;
  function reveal() {
    clearTimeout(timer);
    player.classList.remove("is-idle");
    if (!video.paused)
      timer = window.setTimeout(() => {
        if (!video.paused && !scrubbing && !controls.matches(":hover"))
          player.classList.add("is-idle");
      }, 1200);
  }
  function toggle() {
    if (video.paused) void video.play().catch(reveal);
    else video.pause();
  }
  const triangle = "M6 4L20 12 6 20Z";
  const start = control(play, triangle, toggle);
  start.className = "player-start";
  const transport = control(play, triangle, toggle);
  const time = node("span");
  const seek = node("input");
  seek.type = "range";
  seek.min = "0";
  seek.step = "0.01";
  seek.value = "0";
  seek.setAttribute("aria-label", t("Seek", "播放进度", "播放進度"));
  const duration = () => Number.isFinite(video.duration) ? video.duration : 0;
  const stamp = (v: number) =>
    Math.floor(v / 60) + ":" + String(Math.floor(v % 60)).padStart(2, "0");
  function update() {
    const total = duration();
    seek.max = String(total);
    if (!scrubbing) seek.value = String(video.currentTime);
    const pct = total > 0 ? Math.min(100, Math.max(0, (Number(seek.value) / total) * 100)) : 0;
    seek.style.setProperty("--fill", pct + "%");
    const label = stamp(video.currentTime) + " / " + stamp(Math.ceil(total));
    if (time.textContent === label) return;
    time.textContent = label;
    seek.setAttribute("aria-valuetext", time.textContent);
  }
  seek.oninput = () => {
    const total = duration();
    if (total) {
      video.currentTime = Number(seek.value);
      seek.style.setProperty(
        "--fill",
        Math.min(100, Math.max(0, (Number(seek.value) / total) * 100)) + "%",
      );
    }
    reveal();
  };
  const sound = control("", "", () => {
    video.muted = !video.muted;
    if (!video.muted && !video.volume) video.volume = 0.5;
  });
  const audio = node("div", null, "player-audio");
  const level = node("input");
  level.type = "range";
  level.min = "0";
  level.max = "1";
  level.step = "0.02";
  level.setAttribute("aria-label", t("Volume", "音量", "音量"));
  level.oninput = () => {
    video.volume = Number(level.value);
    video.muted = video.volume === 0;
    reveal();
  };
  audio.append(sound, level);
  function volume() {
    const val = video.muted ? 0 : video.volume;
    level.value = String(val);
    level.style.setProperty("--fill", Math.round(val * 100) + "%");
    const muteLabel = video.muted ? t("Unmute", "取消静音", "取消靜音") : t("Mute", "静音", "靜音");
    sound.title = muteLabel;
    sound.setAttribute("aria-label", muteLabel);
    sound.querySelector("path")!.setAttribute(
      "d",
      "M3 9H7L12 5V19L7 15H3Z "
        + (video.muted ? "M16 9L22 15M16 15L22 9" : "M16 8Q20 12 16 16M19 5Q25 12 19 19"),
    );
  }
  const full = control(
    t("Fullscreen", "全屏", "全螢幕"),
    "M3 9V4H9M15 4H21V9M21 15V20H15M9 20H3V15",
    () => {
      if (document.fullscreenElement === player) void document.exitFullscreen();
      else if (player.requestFullscreen) void player.requestFullscreen().catch(() => {});
      else
        (video as HTMLVideoElement & { webkitEnterFullscreen?: () => void })
          .webkitEnterFullscreen?.();
    },
  );
  controls.append(transport, time, seek, audio, full);
  video.replaceWith(player);
  video.controls = false;
  player.append(video, start, controls);
  function state() {
    start.hidden = !video.paused;
    const actionLabel = video.paused ? play : pause;
    transport.title = actionLabel;
    transport.setAttribute("aria-label", actionLabel);
    transport.querySelector("path")!.setAttribute(
      "d",
      video.paused ? triangle : "M6 5H10V19H6ZM14 5H18V19H14Z",
    );
    reveal();
  }
  video.onclick = toggle;
  video.onplay = state;
  video.onpause = state;
  video.ontimeupdate = update;
  video.ondurationchange = update;
  video.onvolumechange = volume;
  player.onpointermove = reveal;
  controls.onpointerenter = reveal;
  controls.onpointerleave = reveal;
  player.addEventListener("focusin", reveal);
  player.addEventListener("focusout", e => {
    if (!player.contains(e.relatedTarget as Node | null)) reveal();
  });
  player.onpointerleave = () => {
    clearTimeout(timer);
    if (!video.paused && !scrubbing) player.classList.add("is-idle");
  };
  for (const slider of [seek, level]) {
    slider.onpointerdown = () => {
      scrubbing = true;
    };
    slider.onpointerup = slider.onpointercancel = slider.onlostpointercapture = () => {
      scrubbing = false;
      reveal();
    };
  }
  video.onerror = () => {
    player.replaceWith(
      node("small", t("Video unavailable", "视频不可用", "影片無法使用"), "desk-hint"),
    );
  };
  // WebKit may paint a blank paused video until its first seek. Never play to fetch a frame.
  const cue = () => {
    if (video.paused && !video.currentTime && duration() > 0.01) video.currentTime = 0.01;
  };
  if (video.readyState >= 1) cue();
  else video.addEventListener("loadedmetadata", cue, { once: true });
  video.preload = "auto";
  state();
  update();
  volume();
}
