"use strict";
const $ = selector => document.querySelector(selector);
const gallery = $("#gallery");
const dialog = $("dialog");
const detail = $("#detail");
const hosts = [
  ["mac", "macOS", "WKWebView"],
  ["windows", "Windows", "WebView2"],
  ["linux", "Linux", "WebKitGTK"],
];
const pages = {
  task: "任务",
  chat: "聊天",
  models: "模型选择",
  tools: "右侧工具栏",
  settings: "设置",
  motion: "动效",
};
const params = new URLSearchParams(location.search);
let view = Object.hasOwn(pages, params.get("page")) ? params.get("page") : "task";
let theme = params.get("theme") === "dark" ? "dark" : "light";
let versions, selected, active = 0;
const button = (text, action) => {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = action;
  return b;
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", "#" + name);
  svg.append(use);
  return svg;
}
function pressed(el, state) {
  el.setAttribute("aria-pressed", String(state));
}
function inspect(enabled) {
  pressed($("#magnify"), enabled);
  gallery.classList.toggle("inspect", enabled);
  for (const key of ["--x", "--y"]) gallery.style.removeProperty(key);
  $("#tip").replaceChildren(
    icon(enabled ? "lens" : view === "motion" ? "play" : "cursor"),
    enabled
      ? "移动指针同步查看细节，按 Esc 退出"
      : view === "motion"
      ? "模型选择器展开动效（浅色）"
      : (matchMedia("(max-width: 760px)").matches
        ? "轻触预览图查看大图"
        : "点击查看大图，用 ← → 切换系统"),
  );
}
function resetScale() {
  $("#canvas").classList.remove("zoomed");
  pressed($("#zoom"), false);
}
function openImage(index) {
  active = (index + hosts.length) % hosts.length;
  resetScale();
  const image = gallery.querySelectorAll("img")[active];
  detail.src = image.src;
  detail.alt = image.alt;
  Array.from($("#switcher").children).forEach((b, i) => pressed(b, i === active));
  if (!dialog.open) dialog.showModal();
}
function setScale(event) {
  const box = detail.getBoundingClientRect();
  const x = event.target === detail ? (event.clientX - box.left) / box.width : .5;
  const y = event.target === detail ? (event.clientY - box.top) / box.height : .5;
  const canvas = $("#canvas");
  const zoomed = canvas.classList.toggle("zoomed");
  pressed($("#zoom"), zoomed);
  canvas.scrollLeft = detail.clientWidth * x - canvas.clientWidth / 2;
  canvas.scrollTop = detail.clientHeight * y - canvas.clientHeight / 2;
}
function render() {
  const motion = view === "motion";
  const version = selected.version;
  const query = new URLSearchParams({ version, page: view, theme });
  if (location.protocol !== "file:") history.replaceState(null, "", "?" + query);
  $("#version").value = version;
  $("#run").href = "https://github.com/CoBun-Oven/CoBun/actions/runs/" + selected.run;
  document.documentElement.dataset.theme = theme;
  for (const tab of $("nav").children) pressed(tab, tab.dataset.page === view);
  for (const mode of ["light", "dark"]) {
    pressed($("#" + mode), mode === theme);
    $("#" + mode).disabled = motion;
  }
  $("#magnify").disabled = motion;
  inspect(false);
  gallery.replaceChildren();
  $("#notice").hidden = true;
  for (const [index, [id, name, engine]] of hosts.entries()) {
    const figure = document.createElement("figure");
    const caption = document.createElement("figcaption");
    const title = document.createElement("h2");
    title.textContent = name;
    const label = document.createElement("small");
    label.textContent = engine;
    caption.append(icon("logo-" + id), title, label);
    figure.append(caption);
    const file = "screens/" + version + "/" + id + "/";
    const media = document.createElement(motion ? "video" : "img");
    media.onerror = () => {
      if (!media.isConnected) return;
      $("#notice").textContent = "部分预览加载失败，请刷新重试或查看生成记录。";
      $("#notice").hidden = false;
    };
    if (motion) {
      media.controls = true;
      media.muted = true;
      media.playsInline = true;
      media.loop = true;
      media.poster = file + "models-light.png";
      media.setAttribute("aria-label", name + " 模型选择动效");
      media.src = file + "motion.mp4";
      figure.append(media);
    } else {
      const expand = button("", () => openImage(index));
      expand.append(icon("expand"));
      expand.setAttribute("aria-label", "查看 " + name + " 大图");
      caption.append(expand);
      const frame = button("", () => openImage(index));
      frame.className = "frame";
      media.alt = name + " · " + pages[view] + (theme === "dark" ? " · 深色" : " · 浅色");
      media.src = file + view + "-" + theme + ".png";
      frame.append(media);
      frame.onpointermove = event => {
        if (!gallery.classList.contains("inspect")) return;
        const r = frame.getBoundingClientRect();
        gallery.style.setProperty("--x", (event.clientX - r.left) / r.width * 100 + "%");
        gallery.style.setProperty("--y", (event.clientY - r.top) / r.height * 100 + "%");
      };
      figure.append(frame);
    }
    gallery.append(figure);
  }
  $("footer").hidden = false;
  if (motion && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (const player of gallery.querySelectorAll("video")) player.play().catch(() => {});
  }
}
async function init() {
  versions = JSON.parse($("#builds").textContent);
  if (
    !Array.isArray(versions) || !versions.length
    || !versions.every(v => /^\d+\.\d+\.\d+$/.test(v.version) && /^\d+$/.test(v.run))
  ) throw Error("No build");
  selected = versions.find(v => v.version === params.get("version")) || versions[0];
  for (const item of versions) $("#version").add(new Option("v" + item.version, item.version));
  if (versions.length > 1) $("#version").hidden = false;
  else $("#edition").textContent = "v" + selected.version;
  $("#version").onchange = () => {
    selected = versions[$("#version").selectedIndex];
    render();
  };
  for (const [key, value] of Object.entries(pages)) {
    const b = button(value, () => {
      view = key;
      render();
    });
    b.dataset.page = key;
    b.prepend(icon(key === "motion" ? "play" : key));
    $("nav").append(b);
  }
  hosts.forEach(([, name], i) => $("#switcher").append(button(name, () => openImage(i))));
  for (const mode of ["light", "dark"])
    $("#" + mode).onclick = () => {
      theme = mode;
      render();
    };
  $("#magnify").onclick = () => inspect(!gallery.classList.contains("inspect"));
  $("#zoom").onclick = detail.onclick = setScale;
  $("#exit").onclick = () => dialog.close();
  dialog.onclick = e => {
    if (e.target === dialog) dialog.close();
  };
  document.addEventListener("keydown", e => {
    if (!dialog.open) {
      if (e.key === "Escape") inspect(false);
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      openImage(active + (e.key === "ArrowLeft" ? -1 : 1));
    }
  });
  render();
}
init().catch(() => {
  $("#notice").hidden = false;
  $("#notice").textContent = "暂时无法读取版本，请刷新重试。";
});
