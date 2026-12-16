import type { Terminal } from "@xterm/xterm";
import type { DeskStatus, DeskControls } from "./WorkbenchDesk.js";

type ShellSession = {
  id: string;
  term: Terminal;
  view: HTMLDivElement;
  index: number;
  closed?: boolean;
  pending?: boolean;
};
type TerminalAction = "open" | "write" | "resize" | "read" | "close";
type Bridge = {
  postMessage: (
    input: Record<string, unknown>,
  ) => Promise<{ id?: string; bytes?: string; done?: boolean }>;
};
interface ShellRuntime extends DeskControls {
  readonly data: DeskStatus;
  readonly epoch: string;
  readonly scope: string;
  readonly chat: boolean;
}

/** PTY traffic stays in the desktop bridge. The shared HTTP service has no shell endpoint. */
export function createDeskTerminal(runtime: ShellRuntime) {
  const {
    byId,
    t,
    node,
    button,
    heading,
    hint,
    line,
    active,
    showToast,
    backgroundControls,
    liveTools,
    api,
    setWorkbench,
  } = runtime;
  const host = window as unknown as Window & {
    webkit?: { messageHandlers?: { cobunDesktopTerminal?: Bridge } };
    Terminal: typeof Terminal;
  };
  const bridge = host.webkit?.messageHandlers?.cobunDesktopTerminal;
  const area = byId("shellView");
  const actions = byId("shellActions");
  const sessions = new Map<string, ShellSession[]>();
  let timer: number | undefined,
    loading: Promise<void> | undefined,
    serial = 0,
    jobsKey: string | undefined,
    portsKey = 0,
    focused: ShellSession | undefined;
  function palette() {
    const style = getComputedStyle(document.documentElement);
    const color = (token: string) => style.getPropertyValue("--" + token).trim();
    const dark = style.colorScheme === "dark";
    const background = color("canvas"), foreground = color("sidebar-ink");
    return {
      background,
      foreground,
      cursor: color("accent"),
      cursorAccent: background,
      selectionBackground: dark ? "#37534c" : "#c9dfd9",
      selectionForeground: foreground,
      black: dark ? "#37332f" : "#3d3934",
      brightBlack: color("sidebar-muted"),
      red: color("danger"),
      brightRed: dark ? "#ffaaa3" : "#a53630",
      green: color("success"),
      brightGreen: dark ? "#a0d8a8" : "#2e704a",
      yellow: dark ? "#dfb876" : "#906022",
      brightYellow: dark ? "#f4cf95" : "#895214",
      blue: dark ? "#92b5ed" : "#375d96",
      brightBlue: dark ? "#b6d3ff" : "#28559a",
      magenta: dark ? "#d6a1d2" : "#8a497f",
      brightMagenta: dark ? "#ecb9e6" : "#904689",
      cyan: color("accent"),
      brightCyan: color("accent-strong"),
      white: dark ? "#ede9e4" : "#d8d2ca",
      brightWhite: dark ? "#fffaf2" : "#fffdf9",
    };
  }
  new MutationObserver(() => {
    const theme = palette();
    for (const group of sessions.values())
      for (const session of group) session.term.options.theme = theme;
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  function iconAction(label: string, fn: () => void, icon: string) {
    const b = button(label, fn, icon, "desk-icon");
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  }
  const call = (action: TerminalAction, body: Record<string, unknown>) =>
    bridge!.postMessage({ action, ...body });
  const failed = () =>
    showToast(t("Terminal unavailable", "无法连接终端", "無法連線至終端機"), "warning");
  function assets() {
    if (!loading)
      loading = new Promise<void>((resolve, reject) => {
        const css = node("link");
        css.rel = "stylesheet";
        css.href = "/assets/terminal.css";
        const js = node("script");
        js.src = "/assets/terminal.js";
        let pending = 2;
        css.onload = js.onload = () => {
          if (--pending === 0) resolve();
        };
        css.onerror = js.onerror = () => {
          css.remove();
          js.remove();
          reject(new Error("Terminal assets unavailable"));
        };
        document.head.append(css, js);
      }).catch(error => {
        loading = undefined;
        throw error;
      });
    return loading;
  }
  function fit(session?: ShellSession) {
    if (!session || !active("terminal") || session !== focused || !area.clientWidth) return;
    const { term, id } = session;
    const screen = session.view.querySelector<HTMLElement>(".xterm-screen");
    if (!screen?.offsetWidth || !screen.offsetHeight) return;
    const cols = Math.min(
      400,
      Math.max(15, Math.floor((session.view.clientWidth - 12) * term.cols / screen.offsetWidth)),
    );
    const rows = Math.min(
      200,
      Math.max(4, Math.floor(session.view.clientHeight * term.rows / screen.offsetHeight)),
    );
    if (cols === term.cols && rows === term.rows) return;
    term.resize(cols, rows);
    void call("resize", { id, cols, rows }).catch(failed);
  }
  new ResizeObserver(() => fit(focused)).observe(area);
  function poll(session: ShellSession) {
    if (session !== focused || !active("terminal") || session.closed || session.pending) return;
    session.pending = true;
    void call("read", { id: session.id }).then(result => {
      if (result.bytes)
        session.term.write(Uint8Array.from(atob(result.bytes), c => c.charCodeAt(0)));
      if (result.done) {
        session.closed = true;
        session.term.writeln("\r\n[exit]");
      }
    }).catch(() => {
      session.closed = true;
      failed();
    }).finally(() => {
      session.pending = false;
      if (session.closed && session === focused)
        actions.querySelector(".desk-shell-tab:has([aria-pressed=true])")?.classList.add(
          "is-closed",
        );
      if (session === focused && active("terminal") && !session.closed)
        timer = window.setTimeout(() => poll(session), 65);
    });
  }
  const font = "ui-monospace, Menlo, monospace";
  // Start zsh within the available width. Its first prompt can arrive before resize.
  function initialColumns() {
    const context = node("canvas").getContext("2d");
    if (!context) return 15;
    context.font = "13px " + font;
    const width = Math.ceil(context.measureText("W").width) || 9;
    return Math.min(400, Math.max(15, Math.floor((actions.clientWidth - 40) / width)));
  }
  async function start() {
    const key = runtime.scope;
    const cwd = runtime.data.workspace;
    try {
      await assets();
      if (runtime.scope !== key || !active("terminal")) return;
      const result = await call("open", { cwd, cols: initialColumns() });
      if (!result.id) return;
      const id = result.id;
      if (runtime.scope !== key) {
        await call("close", { id });
        return;
      }
      const term = new host.Terminal({
        fontFamily: font,
        fontSize: 13,
        lineHeight: 1.4,
        cursorStyle: "bar",
        cursorWidth: 2,
        cursorInactiveStyle: "none",
        minimumContrastRatio: 4.5,
        scrollback: 2000,
        allowProposedApi: false,
        theme: palette(),
      });
      const view = node("div");
      area.append(view);
      area.hidden = false;
      const session: ShellSession = { id, term, view, index: ++serial };
      const group = sessions.get(key) || [];
      group.push(session);
      sessions.set(key, group);
      focused = session;
      term.open(view);
      term.onData(text => {
        if (!session.closed && session === focused && active("terminal") && runtime.scope === key) {
          if (text.length > 32768) {
            failed();
            return;
          }
          void call("write", { id, text }).catch(failed);
        }
      });
      display();
      if (active("terminal")) term.focus();
    } catch {
      failed();
    }
  }
  function close(current: ShellSession) {
    if (
      !current.closed && !window.confirm(
        t(
          "Close this shell and stop its foreground job?",
          "关闭终端并停止前台进程？",
          "關閉終端機並停止前景程序？",
        ),
      )
    ) return;
    sessions.set(runtime.scope, sessions.get(runtime.scope)!.filter(s => s !== current));
    current.closed = true;
    void call("close", { id: current.id }).catch(failed);
    current.term.dispose();
    current.view.remove();
    if (focused === current) focused = undefined;
    display();
  }
  function commands() {
    const pane = byId("shellAgent");
    pane.replaceChildren(heading(t("Agent commands", "智能体命令", "智慧體命令")));
    const command = (text: string, status: string) => {
      const result = status === "success"
        ? t("Done", "完成", "完成")
        : status === "running" || status === "pending"
        ? t("Running", "进行中", "進行中")
        : status === "denied"
        ? t("Denied", "已拒绝", "已拒絕")
        : t("Failed", "失败", "失敗");
      const row = line(node("pre", text, "desk-command"), node("small", result));
      row.dataset.status = status;
      if (status === "running" || status === "pending") row.setAttribute("aria-busy", "true");
      pane.append(row);
    };
    const isCommand = (tool: { name: string }) =>
      /command|shell|exec|bash|terminal|run_tests/i.test(tool.name);
    const records = [...liveTools.values()].filter(isCommand).reverse();
    for (const tool of records)
      command(tool.text || runtime.displayToolName(tool.name), tool.status);
    if (!records.length) {
      for (const record of (runtime.data.review?.toolCalls || []).filter(isCommand).slice(0, 10))
        command(runtime.displayToolName(record.name), record.status);
      if (pane.childElementCount === 1) pane.replaceChildren();
    }
  }
  function jobs() {
    const key = JSON.stringify([
      runtime.epoch,
      runtime.data.backgroundTasks?.map(task => [task.id, task.status, task.exitCode]),
    ]);
    if (key === jobsKey) return;
    jobsKey = key;
    const jobs = byId("shellJobs");
    jobs.replaceChildren();
    if (runtime.data.backgroundTasks?.length) {
      jobs.append(heading(t("Background tasks", "后台任务", "背景任務")));
      backgroundControls(runtime.data, jobs);
    }
  }
  async function ports() {
    const key = ++portsKey;
    const portScope = runtime.epoch;
    const panel = byId("shellPorts");
    const refresh = iconAction(t("Refresh", "刷新", "重新整理"), ports, "reload");
    const row = line(heading(t("Local ports", "本地端口", "本機連接埠")), refresh);
    panel.setAttribute("aria-busy", "true");
    panel.replaceChildren(row);
    try {
      const result = await api("browserPorts") as {
        ports?: Array<{ url: string; label: string; port: number }>;
      };
      if (portScope !== runtime.epoch || key !== portsKey) return;
      for (const port of result.ports || []) {
        const label = port.label.endsWith(":" + port.port)
          ? port.label
          : port.label + " · " + port.port;
        panel.append(button(
          label,
          () => {
            setWorkbench("browser", false);
            (byId("browserAddress") as HTMLInputElement).value = port.url;
            (byId("browserAddressForm") as HTMLFormElement).requestSubmit();
          },
          "external",
          "desk-port",
        ));
      }
      if (panel.childElementCount === 1)
        row.insertBefore(hint(t("No previews", "暂无预览", "暫無預覽")), refresh);
    } catch {
      if (portScope === runtime.epoch && key === portsKey)
        row.insertBefore(hint(t("Unavailable", "不可用", "無法使用")), refresh);
    } finally {
      if (key === portsKey) panel.removeAttribute("aria-busy");
    }
  }
  function display() {
    clearTimeout(timer);
    for (const el of Array.from(area.children)) if (el instanceof HTMLElement) el.hidden = true;
    area.hidden = true;
    if (!active("terminal") || runtime.chat) return;
    const group = sessions.get(runtime.scope) || [];
    if (!focused || !group.includes(focused)) focused = group.at(-1);
    actions.replaceChildren();
    if (bridge) {
      const tabs = node("div", null, "desk-shell-tabs");
      if (!group.length) {
        const path = runtime.data.workspace;
        const folder = heading(path.split("/").pop() || t("Terminal", "终端", "終端機"));
        folder.title = path;
        const prompt = node("span", null, "desk-prompt");
        prompt.innerHTML = runtime.icons.commands;
        prompt.setAttribute("aria-hidden", "true");
        tabs.append(prompt, folder);
      }
      actions.append(tabs);
      for (const session of group) {
        const b = button("zsh " + session.index, () => {
          focused = session;
          display();
          session.term.focus();
        }, "commands");
        b.setAttribute("aria-pressed", String(focused === session));
        const tab = node("div", null, "desk-shell-tab");
        if (session.closed) tab.classList.add("is-closed");
        const label = t("Close terminal ", "关闭终端 ", "關閉終端機 ") + session.index;
        tab.append(b, iconAction(label, () => close(session), "close"));
        tabs.append(tab);
      }
      const label = t("New shell", "新建终端", "新增終端機");
      actions.append(group.length ? iconAction(label, start, "add") : button(label, start, "add"));
      tabs.querySelector<HTMLElement>("[aria-pressed=true]")?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
      if (focused) {
        area.hidden = false;
        focused.view.hidden = false;
        fit(focused);
        poll(focused);
      }
    } else
      actions.append(
        hint(
          t(
            "Interactive shells are available in the Mac app.",
            "交互终端可在 Mac 客户端使用。",
            "互動終端機可在 Mac 用戶端使用。",
          ),
        ),
      );
    commands();
    jobs();
    void ports();
  }
  return { display, commands, jobs };
}
