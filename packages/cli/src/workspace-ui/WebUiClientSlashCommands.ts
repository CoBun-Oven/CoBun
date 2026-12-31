import {
  BUILTIN_SLASH_COMMANDS,
  SLASH_COMMAND_DEFINITIONS,
} from "../workspace-input/SlashCommandCatalog.js";
import { extractTrailingAtMention, formatFileMention } from "../workspace-input/AtFileMentions.js";

const WEB_UI_SLASH_COMMANDS = JSON.stringify(
  SLASH_COMMAND_DEFINITIONS.filter(({ webSuggested }) => webSuggested).map(
    ({ command, usage, description, category, suggestions }) => ({
      command,
      usage,
      description,
      category,
      suggestions,
    }),
  ),
);
const WEB_UI_RESERVED_SLASH_COMMANDS = JSON.stringify(BUILTIN_SLASH_COMMANDS);

export interface SkillCompletionCandidate {
  name?: string;
  displayName?: string;
  shortDescription?: string;
  description?: string;
  disabled?: boolean;
  reviewStatus?: string;
}

/** Extract a trailing `$skill-name` token immediately before the prompt cursor. */
export function extractTrailingSkillMention(
  beforeCursor: string,
): { start: number; query: string } | null {
  const match = beforeCursor.match(/(?:^|\s)\$([a-z0-9-]{0,48})$/i);
  if (!match || match.index === undefined) return null;
  const dollarOffset = match[0].indexOf("$");
  return {
    start: match.index + dollarOffset,
    query: (match[1] ?? "").toLowerCase(),
  };
}

/** Filter enabled, non-draft, non-placeholder Skills for `$` composer autocomplete. */
export function filterSkillCompletions(
  catalog:
    | { enabled?: boolean; maxActive?: number; skills?: SkillCompletionCandidate[] }
    | null
    | undefined,
  queryInfo: { start: number; end: number; query: string },
) {
  if (!catalog || catalog.enabled === false || catalog.maxActive === 0) return [];
  const q = String(queryInfo.query || "").toLowerCase();
  return (Array.isArray(catalog.skills) ? catalog.skills : [])
    .filter((skill) => {
      if (!skill?.name || skill.disabled || skill.reviewStatus === "draft") return false;
      if (
        skill.name === "mcm-draft"
        || /^Reserved placeholder\b/i.test(String(skill.description || ""))
      ) {
        return false;
      }
      if (!q) return true;
      return skill.name.toLowerCase().includes(q)
        || String(skill.displayName || "").toLowerCase().includes(q);
    })
    .slice(0, 12)
    .map((skill) => {
      const name = String(skill.name);
      const display = String(skill.displayName || "").trim();
      return {
        command: "$" + name,
        usage: display && display !== name ? display : "",
        description: String(skill.shortDescription || skill.description || "Skill"),
        insertRange: { start: queryInfo.start, end: queryInfo.end, text: "$" + name + " " },
        custom: false,
      };
    });
}

/** Keep the slash/mention/skill completion menu inside the visible conversation bounds. */
export function computeSlashMenuLayout(input: {
  composerTop: number;
  composerBottom: number;
  boundsTop: number;
  boundsBottom: number;
  preferBottom: boolean;
  headingHeight: number;
}): { placement: "top" | "bottom"; resultsMaxHeight: number } {
  const gap = 8;
  const edge = 12;
  const chrome = Math.max(24, Math.round(input.headingHeight)) + 4;
  const spaceAbove = Math.max(0, input.composerTop - gap - (input.boundsTop + edge));
  const spaceBelow = Math.max(0, input.boundsBottom - edge - (input.composerBottom + gap));
  const minComfortable = chrome + 112;
  const placement = input.preferBottom
    ? (spaceBelow >= minComfortable || spaceBelow >= spaceAbove ? "bottom" : "top")
    : (spaceAbove >= minComfortable || spaceAbove >= spaceBelow ? "top" : "bottom");
  const available = placement === "bottom" ? spaceBelow : spaceAbove;
  const cap = placement === "bottom" ? 236 : 288;
  const resultsMaxHeight = Math.max(88, Math.min(cap, Math.floor(available - chrome)));
  return { placement, resultsMaxHeight };
}

/** Strictly typed viewport-aware layout and heading updater for the slash completion menu. */
export function createSlashMenuPresenter(
  elements: {
    composer: HTMLElement;
    conversation?: HTMLElement | null;
    slashCommandMenu: HTMLElement;
    slashCommandResults: HTMLElement;
  },
  syncScrollAffordance: (element: HTMLElement) => void,
  computeLayout: typeof computeSlashMenuLayout,
  mentionTitle: string,
) {
  const heading = elements.slashCommandMenu.querySelector<HTMLElement>(".slash-command-heading");
  const headingTitle = heading?.querySelector<HTMLElement>("strong") ?? null;
  const headingBadge = heading?.querySelector<HTMLElement>("span") ?? null;
  const commandTitle = headingTitle?.textContent || "";

  function position(): void {
    if (elements.slashCommandMenu.hidden) return;
    const composerRect = elements.composer.getBoundingClientRect();
    const convRect = elements.conversation?.getBoundingClientRect?.() ?? null;
    const viewport = window.visualViewport;
    const viewTop = viewport?.offsetTop ?? 0;
    const viewBottom = viewTop + (viewport?.height ?? window.innerHeight);
    const boundsTop = convRect ? Math.max(viewTop, convRect.top) : viewTop;
    const boundsBottom = convRect ? Math.min(viewBottom, convRect.bottom) : viewBottom;
    const headingHeight = heading?.getBoundingClientRect().height || 31;
    const layout = computeLayout({
      composerTop: composerRect.top,
      composerBottom: composerRect.bottom,
      boundsTop,
      boundsBottom,
      preferBottom: Boolean(elements.composer.closest(".empty-composer-slot")),
      headingHeight,
    });
    elements.slashCommandMenu.dataset.placement = layout.placement;
    elements.slashCommandResults.style.maxHeight = layout.resultsMaxHeight + "px";
    syncScrollAffordance(elements.slashCommandResults);
  }

  function setHeading(kind: string): void {
    if (headingTitle) {
      headingTitle.textContent = kind === "mention"
        ? mentionTitle
        : kind === "skill"
        ? "Skills"
        : commandTitle;
    }
    if (headingBadge) {
      headingBadge.textContent = kind === "mention" ? "@" : kind === "skill" ? "$" : "/";
    }
  }

  function reset(): void {
    delete elements.slashCommandMenu.dataset.placement;
    elements.slashCommandResults.style.removeProperty("max-height");
  }

  elements.slashCommandResults.addEventListener(
    "scroll",
    () => syncScrollAffordance(elements.slashCommandResults),
    { passive: true },
  );
  window.addEventListener("resize", position, { passive: true });
  window.visualViewport?.addEventListener("resize", position);
  return { position, setHeading, reset };
}

/** Anchor completions to one draft and selection. Dismissing a menu cancels
 * both queued lookups and responses already on the way back from the host. */
export function bindCompletionCursor(
  prompt: HTMLTextAreaElement,
  refresh: () => void,
  close: () => void,
  extractSkillToken: typeof extractTrailingSkillMention,
  extractMentionToken: typeof extractTrailingAtMention,
) {
  let request: AbortController | undefined;
  let timer: number | undefined;
  let composing = false;
  let start = -1, end = -1, value = "";

  function invalidate() {
    if (timer !== undefined) window.clearTimeout(timer);
    request?.abort();
    request = undefined;
    start = prompt.selectionStart;
    end = prompt.selectionEnd;
    value = prompt.value;
  }
  function same() {
    return start === prompt.selectionStart && end === prompt.selectionEnd && value === prompt.value;
  }
  function begin() {
    request = new AbortController();
    return request.signal;
  }
  function defer(callback: () => void, delay: number) {
    timer = window.setTimeout(callback, delay);
  }
  function sync() {
    if (prompt.ownerDocument.activeElement !== prompt || same() || composing) return;
    refresh();
  }
  prompt.addEventListener("compositionstart", () => {
    composing = true;
    close();
  });
  prompt.addEventListener("compositionend", () => {
    composing = false;
    refresh();
  });
  prompt.addEventListener("selectionchange", sync);
  prompt.addEventListener("click", sync);
  prompt.addEventListener("keyup", event => {
    if (["Home", "End", "ArrowLeft", "ArrowRight"].includes(event.key)) sync();
  });

  function query() {
    if (
      prompt.ownerDocument.body.dataset.mode !== "task" || composing
      || prompt.selectionStart !== prompt.selectionEnd
    ) return null;
    const raw = prompt.value;
    const value = raw.trimStart();
    const cursor = prompt.selectionStart;
    if (cursor < raw.length && (value.startsWith("/") || !/\s/.test(raw[cursor]))) return null;
    if (/^\/[a-z0-9_-]*$/i.test(value) || /^\/mcp__[a-z0-9_.-]*$/i.test(value)) {
      return { kind: "command", value: value.toLowerCase() };
    }
    const argumentMatch = value.match(/^(\/[a-z0-9_-]+)\s+(.*)$/i);
    if (argumentMatch) {
      return {
        kind: "argument",
        command: argumentMatch[1].toLowerCase(),
        value: argumentMatch[2].toLowerCase(),
      };
    }
    if (!value.startsWith("/")) {
      const before = raw.slice(0, cursor);
      const skillToken = extractSkillToken(before);
      if (skillToken) {
        return { kind: "skill", start: skillToken.start, end: cursor, query: skillToken.query };
      }
      const mention = extractMentionToken(before);
      if (mention && !prompt.ownerDocument.body.classList.contains("task-no-project")) {
        return { kind: "mention", start: mention.start, end: cursor, query: mention.query };
      }
    }
    return null;
  }

  return { invalidate, same, query, begin, defer };
}

/** Composer-local slash discovery, including validated custom commands. */
export const WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT = String
  .raw`  const builtInSlashCommands = ${WEB_UI_SLASH_COMMANDS};
  const reservedSlashCommands = new Set(${WEB_UI_RESERVED_SLASH_COMMANDS});
  const extractSkillToken = ${extractTrailingSkillMention.toString()};
  const buildSkillMatches = ${filterSkillCompletions.toString()};
  const slashMenuPresenter = (${createSlashMenuPresenter.toString()})(elements, syncScrollAffordance, ${computeSlashMenuLayout.toString()}, language !== 'en' ? chinese('工作区文件', '工作區檔案') : 'Workspace files');
  let slashCommands = builtInSlashCommands.map((definition) => ({
    command: definition.command,
    usage: definition.usage,
    description: definition.description[language] || definition.description.zh,
    category: definition.category,
    suggestions: definition.suggestions || [],
    custom: false,
  }));
  let slashCommandMatches = [];
  let slashCommandSelection = 0;
  const formatMention = ${formatFileMention.toString()};
  let cachedWorkspaceFiles = [];
  const cursor = (${bindCompletionCursor.toString()})(elements.prompt, () => {
    slashCommandSelection = 0;
    renderSlashCommands();
  }, closeSlashCommands, extractSkillToken, ${extractTrailingAtMention.toString()});

  function closeSlashCommands() {
    cursor.invalidate();
    elements.slashCommandMenu.hidden = true;
    elements.slashCommandMenu.setAttribute('aria-hidden', 'true');
    slashMenuPresenter.reset();
    elements.prompt.setAttribute('aria-expanded', 'false');
    elements.prompt.removeAttribute('aria-activedescendant');
  }

  function syncSlashCommandSelection() {
    let activeId = '';
    elements.slashCommandResults.querySelectorAll('.slash-command-option').forEach((button, index) => {
      const selected = index === slashCommandSelection;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) {
        activeId = button.id;
        button.scrollIntoView({ block: 'nearest' });
      }
    });
    if (activeId) elements.prompt.setAttribute('aria-activedescendant', activeId);
  }

  function chooseSlashCommand(index) {
    const definition = slashCommandMatches[index];
    if (!definition || state.busy || !cursor.same()) {
      closeSlashCommands();
      return;
    }
    if (definition.insertRange) {
      const raw = elements.prompt.value;
      const { start, end, text } = definition.insertRange;
      const insert = raw[end] === " " ? text.trimEnd() : text;
      if (elements.prompt.maxLength >= 0 && raw.length - (end - start) + insert.length > elements.prompt.maxLength) {
        showToast(stageCopy("The draft is too long.", "草稿过长，请缩短后再插入。", "草稿過長，請縮短後再插入。"), "warning");
        return;
      }
      elements.prompt.setRangeText(insert, start, end, "end");
      const nextCursor = start + text.length;
      if (typeof elements.prompt.setSelectionRange === 'function') {
        elements.prompt.setSelectionRange(nextCursor, nextCursor);
      }
    } else {
      elements.prompt.value = definition.insertValue || (definition.command + (definition.usage ? ' ' : ''));
    }
    drafts.save(elements.prompt.value);
    autoSizePrompt();
    updateSendButtonState();
    closeSlashCommands();
    elements.prompt.focus();
  }

  function applyMentionMatches(queryInfo, files) {
    const queryLower = String(queryInfo.query || '').toLowerCase();
    const list = (Array.isArray(files) ? files : [])
      .filter((file) => !queryLower || String(file).toLowerCase().includes(queryLower))
      .slice(0, 10);
    slashCommandMatches = list.map((filePath) => ({
      command: '@' + filePath,
      usage: '',
      description: language !== 'en' ? chinese('附加上下文', '附加上下文') : 'Attach context',
      insertRange: { start: queryInfo.start, end: queryInfo.end, text: formatMention(filePath) + ' ' },
      custom: false,
    }));
    renderSlashMenuNodes('mention');
  }

  function renderSlashMenuNodes(kind = 'command') {
    slashMenuPresenter.setHeading(kind);
    slashCommandSelection = Math.max(0, Math.min(slashCommandSelection, slashCommandMatches.length - 1));
    elements.slashCommandResults.replaceChildren();
    slashCommandMatches.forEach((definition, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'slash-command-option-' + index;
      button.className = 'slash-command-option';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', index === slashCommandSelection ? 'true' : 'false');
      const invocation = document.createElement('span');
      invocation.className = 'slash-command-invocation';
      const command = document.createElement('strong');
      command.textContent = definition.command;
      const usage = document.createElement('small');
      usage.textContent = definition.usage || '';
      invocation.append(command, usage);
      const description = document.createElement('span');
      description.className = 'slash-command-description';
      description.textContent = definition.description;
      button.append(invocation, description);
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('mouseenter', () => {
        slashCommandSelection = index;
        syncSlashCommandSelection();
      });
      button.addEventListener('click', () => chooseSlashCommand(index));
      elements.slashCommandResults.append(button);
    });
    elements.slashCommandEmpty.hidden = slashCommandMatches.length !== 0;
    elements.slashCommandMenu.hidden = false;
    elements.slashCommandMenu.setAttribute('aria-hidden', 'false');
    elements.prompt.setAttribute('aria-expanded', 'true');
    slashMenuPresenter.position();
    syncSlashCommandSelection();
  }

  function renderSlashCommands() {
    cursor.invalidate();
    const query = cursor.query();
    if (query === null || state.busy) {
      closeSlashCommands();
      return;
    }
    if (query.kind === 'skill' || query.kind === 'mention') {
      if (query.kind === "skill" && !state.skills) closeSlashCommands();
      const signal = cursor.begin();
      const scope = state.status?.workspaceScope;
      const active = () => !signal.aborted && cursor.same() && !state.busy
        && scope === state.status?.workspaceScope && document.body.dataset.mode === 'task'
        && document.activeElement === elements.prompt;
      if (query.kind === 'skill') {
        if (!state.skills) {
          void loadSkills(false).then(() => {
            if (active() && state.skills) renderSlashCommands();
          }).catch(() => {});
          return;
        }
        slashCommandMatches = buildSkillMatches(state.skills, query);
        if (!slashCommandMatches.length) { closeSlashCommands(); return; }
        renderSlashMenuNodes('skill');
        return;
      }
      applyMentionMatches(query, cachedWorkspaceFiles);
      cursor.defer(async () => {
        if (!active()) return;
        try {
          const result = await api('completions', { query: { query: query.query }, signal });
          if (!active() || !Array.isArray(result.files)) return;
          if (!query.query) cachedWorkspaceFiles = result.files;
          applyMentionMatches(query, result.files);
        } catch {
          // Cached matches remain usable offline.
        }
      }, cachedWorkspaceFiles.length ? 80 : 10);
      return;
    }
    if (query.kind === 'argument') {
      const definition = slashCommands.find((candidate) => candidate.command === query.command);
      slashCommandMatches = definition
        ? (definition.suggestions || [])
            .filter((suggestion) => suggestion.value.toLowerCase().startsWith(query.value))
            .map((suggestion) => ({
              command: definition.command + ' ' + suggestion.value.trimEnd(),
              usage: '',
              description: suggestion.description[language] || suggestion.description.zh,
              insertValue: definition.command + ' ' + suggestion.value,
              custom: false,
            }))
            .slice(0, 10)
        : [];
    } else {
      slashCommandMatches = slashCommands
        .filter((definition) => definition.command.toLowerCase().startsWith(query.value))
        .sort((left, right) => {
          const leftExact = left.command === query.value ? 0 : 1;
          const rightExact = right.command === query.value ? 0 : 1;
          return leftExact - rightExact || left.command.localeCompare(right.command);
        })
        .slice(0, 50);
    }
    renderSlashMenuNodes();
  }

  let slashRequest = 0;
  async function loadSlashCommands() {
    const request = ++slashRequest;
    if (document.body.dataset.mode === 'chat') {
      closeSlashCommands();
      return;
    }
    try {
      const result = await api('completions');
      if (request !== slashRequest) return;
      if (Array.isArray(result.files)) cachedWorkspaceFiles = result.files;
      const available = new Set(Array.isArray(result.commands) ? result.commands : []);
      const customDetails = new Map(
        (Array.isArray(result.commandDetails) ? result.commandDetails : [])
          .filter((detail) => detail && typeof detail.command === 'string')
          .map((detail) => [detail.command, detail]),
      );
      const custom = Array.from(available)
        .filter((command) => customDetails.get(command)?.source === 'mcp'
          ? /^\/mcp__[a-z0-9_.-]{1,120}__[a-z0-9_.-]{1,128}$/i.test(command)
          : /^\/[a-z0-9][a-z0-9_-]{0,47}$/i.test(command))
        .filter((command) => !reservedSlashCommands.has(command))
        .map((command) => {
          const detail = customDetails.get(command) || {};
          return {
            command,
            usage: typeof detail.argumentHint === 'string' && detail.argumentHint.trim()
              ? detail.argumentHint.trim()
              : '[arguments]',
            description: typeof detail.description === 'string' && detail.description.trim()
              ? detail.description.trim()
              : language !== 'en' ? chinese('自定义提示词命令', '自訂提示詞命令') : 'Custom prompt command',
            category: 'workflow',
            suggestions: [],
            custom: true,
          };
        });
      slashCommands = [
        ...builtInSlashCommands.map((definition) => ({
          command: definition.command,
          usage: definition.usage,
          description: definition.description[language] || definition.description.zh,
          category: definition.category,
          suggestions: definition.suggestions || [],
          custom: false,
        })),
        ...custom,
      ];
    } catch {
      // Built-ins remain available when optional workspace discovery fails.
    }
  }

  onShortcutKeydown(elements.prompt, (event) => {
    if (elements.slashCommandMenu.hidden) return;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && slashCommandMatches.length) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      slashCommandSelection = (slashCommandSelection + delta + slashCommandMatches.length) % slashCommandMatches.length;
      syncSlashCommandSelection();
    } else if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.ctrlKey && !event.metaKey && slashCommandMatches.length) {
      event.preventDefault();
      event.stopImmediatePropagation();
      chooseSlashCommand(slashCommandSelection);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeSlashCommands();
    }
  });
`;
