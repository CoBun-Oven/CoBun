import { renderUiIcon, type UiIcon } from "./WebUiIcon.js";
import type { WebUiLanguage } from "./WebUiCopy.js";

/** Render an idle address bar. The first website request requires a user navigation. */
export function renderBrowserPreview(
  language: WebUiLanguage,
  nativeBrowserAvailable: boolean,
): string {
  const t = (en: string, zh: string, tw: string) =>
    language === "en" ? en : language === "zh-TW" ? tw : zh;
  const tool = (id: string, icon: UiIcon, label: string) =>
    `<button type="button" class="browser-tool" id="${id}" aria-label="${label}" title="${label}" disabled>${
      renderUiIcon(icon)
    }</button>`;
  const address = t("Website address", "网页地址", "網頁位址");
  return `<section class="safari-workspace" id="browserPreviewPanel" role="tabpanel" aria-labelledby="browserTab" hidden>
    <div class="browser-navigation">
      <div class="browser-history">
        ${
          tool(
            "browserHome",
            "home",
            t("Back to browser home", "回到浏览器主页", "回到瀏覽器主頁"),
          )
        }
        ${
          tool(
            "browserBack",
            "back",
            t("Previous entered address", "上一个输入的地址", "上一個輸入的位址"),
          )
        }
        ${
          tool(
            "browserForward",
            "forward",
            t("Next entered address", "下一个输入的地址", "下一個輸入的位址"),
          )
        }
      </div>
      <form class="browser-address" id="browserAddressForm" aria-label="${address}">
        <input id="browserAddress" type="text" inputmode="url" enterkeyhint="go" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="8192" aria-label="${address}" placeholder="${
          t("Enter a website address", "输入网页地址", "輸入網頁位址")
        }">
        <button
          type="button"
          class="browser-inline-tool"
          id="browserReload"
          aria-label="${t("Reload entered address", "重新载入输入的地址", "重新載入輸入的位址")}"
          title="${t("Reload entered address", "重新载入输入的地址", "重新載入輸入的位址")}"
          disabled
        >${renderUiIcon("restore")}</button>
        <a
          class="browser-external-button"
          id="browserExternal"
          target="_blank"
          rel="noopener noreferrer"
          referrerpolicy="no-referrer"
          aria-label="${t("Open in browser", "在浏览器中打开", "在瀏覽器中開啟")}"
          title="${t("Open in browser", "在浏览器中打开", "在瀏覽器中開啟")}"
          hidden
        >${renderUiIcon("external")}</a>
      </form>
      <button
        type="button"
        class="browser-tool browser-window-button"
        id="browserNewWindow"
        aria-label="${t("Open in new window", "新开窗口", "新開視窗")}"
        title="${t("Open in new window", "新开窗口", "新開視窗")}"
      >${renderUiIcon("newWindow")}</button>
    </div>
    <div id="cobunBrowserLaunchRow" class="browser-launch" data-local="${nativeBrowserAvailable}" hidden><button class="secondary-button" id="cobunBrowserLaunch" type="button" data-error="${
      t(
        "CoBun Browser could not open. Check that the macOS browser is included in your CoBun installation.",
        "无法打开 CoBun 浏览器，请检查安装包是否包含 macOS 浏览器。",
        "無法開啟 CoBun 瀏覽器，請檢查安裝套件是否包含 macOS 瀏覽器。",
      )
    }">${renderUiIcon("compass")} ${
      t("Open CoBun Browser", "打开 CoBun 浏览器", "開啟 CoBun 瀏覽器")
    }</button><small>${
      t(
        "Let this chat click buttons and links with your permission.",
        "授权后，可在当前对话里让 CoBun 点击网页按钮和链接。",
        "授權後，可在目前對話中讓 CoBun 點選網頁按鈕和連結。",
      )
    }</small></div>
    <p id="browserAddressError" class="browser-error" role="alert" hidden data-invalid="${
      t(
        "Enter an HTTPS website or a local development address.",
        "请输入 HTTPS 网址或本地开发地址。",
        "請輸入 HTTPS 網址或本機開發位址。",
      )
    }" data-private="${
      t(
        "Choose a website without sign-in credentials or an CoBun access link.",
        "请选择普通网页地址，并移除登录凭据或 CoBun 访问链接。",
        "請選擇一般網頁位址，並移除登入憑證或 CoBun 存取連結。",
      )
    }" data-local="${
      t(
        "For a local preview, open CoBun using its 127.0.0.1 link and choose a different port.",
        "预览本地网页时，请用 127.0.0.1 链接打开 CoBun，并为网页选择其他端口。",
        "預覽本機網頁時，請用 127.0.0.1 連結開啟 CoBun，並為網頁選擇其他連接埠。",
      )
    }" data-chat="${
      t(
        "Wait for the current chat to connect, then try again.",
        "请等当前对话连接后重试。",
        "請等目前對話連線後重試。",
      )
    }"></p>
    <div class="browser-start" id="browserStart">
      <div class="browser-intro">
        <div class="browser-split-stage" aria-hidden="true">
          <svg class="browser-slate-svg" viewBox="0 0 132 96" width="132" height="96" fill="none">
            <defs>
              <linearGradient id="browser-slate-glint" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#ffffff" stop-opacity="0.46" />
                <stop offset="52%" stop-color="#ffffff" stop-opacity="0.06" />
                <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
              </linearGradient>
              <radialGradient id="browser-slate-aura" cx="50%" cy="48%" r="60%">
                <stop offset="0%" stop-color="#e9dfd0" stop-opacity="0.45" />
                <stop offset="100%" stop-color="#e9dfd0" stop-opacity="0" />
              </radialGradient>
            </defs>
            <ellipse class="browser-slate-shadow" cx="66" cy="85" rx="44" ry="4.5" />
            <g transform="translate(8, -5) rotate(2.5 70 46)">
              <rect class="browser-slate-back" x="28" y="20" width="84" height="54" rx="9" />
            </g>
            <rect class="browser-slate-lip" x="17" y="25" width="94" height="58" rx="10" />
            <rect class="browser-slate-shell" x="17" y="21" width="94" height="58" rx="10" />
            <line class="browser-slate-divider" x1="17" y1="32.5" x2="111" y2="32.5" />
            <circle class="browser-slate-dot" cx="25.5" cy="26.8" r="1.4" />
            <circle class="browser-slate-dot" cx="31" cy="26.8" r="1.4" />
            <circle class="browser-slate-dot" cx="36.5" cy="26.8" r="1.4" />
            <rect class="browser-slate-url" x="45" y="24.8" width="38" height="4" rx="2" />
            <circle class="browser-slate-beacon" cx="101" cy="26.8" r="2.2" />
            <rect class="browser-slate-pane" x="23.5" y="38.5" width="81" height="34" rx="5.5" />
            <rect class="browser-slate-block" x="29.5" y="44" width="34" height="11" rx="3" />
            <line class="browser-slate-line browser-slate-line-accent" x1="29.5" y1="61" x2="54" y2="61" />
            <line class="browser-slate-line" x1="29.5" y1="65.5" x2="46" y2="65.5" />
            <rect class="browser-slate-card" x="68.5" y="44" width="30" height="22.5" rx="3.5" />
            <path class="browser-slate-glint" d="M29 38.5h22L36 72.5h-7a5.5 5.5 0 0 1-5.5-5.5V44A5.5 5.5 0 0 1 29 38.5Z" />
            <rect class="browser-slate-frame" x="23.5" y="38.5" width="81" height="34" rx="5.5" />
          </svg>
        </div>
        <div class="browser-oven-stage" aria-hidden="true">
          <svg class="browser-oven-svg" viewBox="0 0 124 92" width="124" height="92" fill="none">
            <defs>
              <radialGradient id="browser-oven-hearth" cx="50%" cy="62%" r="64%">
                <stop offset="0%" stop-color="#f7ce8e" stop-opacity="0.72" />
                <stop offset="56%" stop-color="#d89248" stop-opacity="0.34" />
                <stop offset="100%" stop-color="#8c5324" stop-opacity="0.12" />
              </radialGradient>
              <linearGradient id="browser-oven-bun" x1="25%" y1="8%" x2="82%" y2="95%">
                <stop offset="0%" stop-color="#ebb975" />
                <stop offset="56%" stop-color="#c9823d" />
                <stop offset="100%" stop-color="#965721" />
              </linearGradient>
              <linearGradient id="browser-oven-glint" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#ffffff" stop-opacity="0.45" />
                <stop offset="48%" stop-color="#ffffff" stop-opacity="0.06" />
                <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
              </linearGradient>
            </defs>
            <ellipse class="browser-oven-shadow" cx="62" cy="83" rx="44" ry="4.5" />
            <path class="browser-oven-wisp browser-oven-wisp-1" d="M51 11c0-3.2 2-4.6 2-8" />
            <path class="browser-oven-wisp browser-oven-wisp-2" d="M62 9.5c0-3.6 2-5.2 2-9" />
            <path class="browser-oven-wisp browser-oven-wisp-3" d="M73 11.5c0-3.2 1.8-4.5 1.8-7.8" />
            <rect class="browser-oven-shell" x="14" y="15" width="96" height="64" rx="11" />
            <line class="browser-oven-divider" x1="14" y1="27" x2="110" y2="27" />
            <circle class="browser-oven-dot" cx="24" cy="21" r="1.5" />
            <circle class="browser-oven-dot" cx="30" cy="21" r="1.5" />
            <circle class="browser-oven-dot" cx="36" cy="21" r="1.5" />
            <rect class="browser-oven-pill" x="45" y="19.2" width="34" height="3.6" rx="1.8" />
            <circle class="browser-oven-pilot" cx="99" cy="21" r="2.1" />
            <rect class="browser-oven-cavity" x="21" y="33" width="82" height="39" rx="6.5" />
            <rect class="browser-oven-glow" x="21" y="33" width="82" height="39" rx="6.5" />
            <line class="browser-oven-heater" x1="29" y1="38.5" x2="95" y2="38.5" />
            <line class="browser-oven-rack" x1="27" y1="62.5" x2="97" y2="62.5" />
            <g class="browser-oven-bun-group">
              <ellipse class="browser-oven-bun-shadow" cx="62" cy="61.5" rx="16.5" ry="1.8" />
              <path class="browser-oven-bun-body" d="M45 58.6C45 48.8 52.4 43 62 43s17 5.8 17 15.6c0 2.5-2.8 3.9-6.8 3.9H51.8c-4 0-6.8-1.4-6.8-3.9Z" />
              <path class="browser-oven-bun-cut" d="M55.2 48.2l3.8 4.8M63.2 48l3.8 4.8" />
            </g>
            <path class="browser-oven-glint" d="M27.5 33h24L35 72h-7.5A6.5 6.5 0 0 1 21 65.5v-26A6.5 6.5 0 0 1 27.5 33Z" />
            <rect class="browser-oven-glass-frame" x="21" y="33" width="82" height="39" rx="6.5" />
          </svg>
        </div>
        <form class="browser-hero-search" id="browserHeroForm" aria-label="${address}">
          <span class="browser-hero-icon" aria-hidden="true">${renderUiIcon("search")}</span>
          <input
            id="browserHeroInput"
            type="text"
            inputmode="url"
            enterkeyhint="go"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            maxlength="8192"
            aria-label="${address}"
            placeholder="${
              t(
                "Enter localhost, website URL, or search...",
                "输入 localhost、网址或搜索关键词...",
                "輸入 localhost、網址或搜尋關鍵字...",
              )
            }"
          />
        </form>
        <div class="browser-shortcuts" id="browserShortcuts" aria-label="${
          t("Running local ports", "运行中的本地端口", "執行中的本機連接埠")
        }" hidden></div>
        <p class="browser-ports-empty" id="browserPortsEmpty" data-project-empty="${
          t(
            "No local port running in this project",
            "当前项目暂无运行中的本地端口",
            "目前專案暫無執行中的本機連接埠",
          )
        }" data-chat-empty="${
          t(
            "No local dev port running",
            "当前暂无运行中的本地端口",
            "目前暫無執行中的本機連接埠",
          )
        }">${
          t(
            "No local dev port running",
            "当前暂无运行中的本地端口",
            "目前暫無執行中的本機連接埠",
          )
        }</p>
        <div class="browser-bookmark-bar">
          <button type="button" class="browser-add-bookmark-trigger" id="browserAddShortcutBtn">
            ${renderUiIcon("add")}<span>${t("Add shortcut", "添加常用网页", "新增常用網頁")}</span>
          </button>
          <form class="browser-add-bookmark-form" id="browserAddShortcutForm" hidden>
            <input id="browserShortcutUrlInput" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="2048" placeholder="${
              t(
                "https://example.com or localhost:4000",
                "输入网址，如 localhost:4000",
                "輸入網址，如 localhost:4000",
              )
            }" aria-label="${t("Shortcut URL", "网页地址", "網頁位址")}" />
            <input id="browserShortcutLabelInput" type="text" autocomplete="off" maxlength="32" placeholder="${
              t("Label (optional)", "名称（可选）", "名稱（選填）")
            }" aria-label="${t("Shortcut name", "快捷名称", "捷徑名稱")}" />
            <div class="browser-add-bookmark-actions">
              <button type="submit" class="browser-bookmark-save">${
                t("Add", "添加", "新增")
              }</button>
              <button type="button" class="browser-bookmark-cancel" id="browserAddShortcutCancel">${
                t("Cancel", "取消", "取消")
              }</button>
            </div>
          </form>
        </div>
        <details><summary>${
          t("Use the Safari extension", "使用 Safari 扩展", "使用 Safari 延伸功能")
        }</summary>
          <p>${
            t(
              "CoBun for Safari lets you share selected text and review form drafts on the original website. Find the extension with this command, add it in Safari Settings → Developer, then connect this workspace from the toolbar.",
              "CoBun for Safari 可以分享选中文字和核对表单草稿。运行下方命令找到扩展，在 Safari 设置 → 开发者中添加临时扩展，再从工具栏连接这个工作区。",
              "CoBun for Safari 可分享選取文字並核對表單草稿。執行下方指令找到延伸功能，在 Safari 設定 → 開發者中加入暫用延伸功能，再從工具列連接此工作區。",
            )
          }</p>
          <code>cobun webui --safari-extension-path</code>
        </details>
      </div>
    </div>
    <div id="browserViewport" class="browser-viewport" data-title="${
      t("Website preview", "网页预览", "網頁預覽")
    }" hidden></div>
    <footer class="browser-footer" id="browserPageActions" hidden>
      <p><span class="browser-footer-host" id="browserFooterHost"></span></p>
      <div><button type="button" id="browserShare">${renderUiIcon("chat")}${
        t("Add address to draft", "追加地址到草稿", "附加位址至草稿")
      }</button>
      <button type="button" id="browserClear">${
        t("Close page", "关闭网页", "關閉網頁")
      }</button></div>
    </footer>
  </section>`;
}
