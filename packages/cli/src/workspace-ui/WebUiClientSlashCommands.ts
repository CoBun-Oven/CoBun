import {
  BUILTIN_SLASH_COMMANDS,
  SLASH_COMMAND_DEFINITIONS,
} from "../workspace-input/SlashCommandCatalog.js";
import { extractTrailingAtMention } from "../workspace-input/AtFileMentions.js";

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

/** Composer-local slash discovery, including validated custom commands. */
export const WEB_UI_CLIENT_SLASH_COMMANDS_SCRIPT = String
  .raw`  const builtInSlashCommands = ${WEB_UI_SLASH_COMMANDS};
  const reservedSlashCommands = new Set(${WEB_UI_RESERVED_SLASH_COMMANDS});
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
  let mentionCompletionSeq = 0;
  let mentionCompletionTimer = 0;
  let cachedWorkspaceFiles = [];
  const extractMentionToken = ${extractTrailingAtMention.toString()};

  function slashCommandQuery() {
    if (document.body.dataset.mode === 'chat') return null;
    const value = elements.prompt.value.trimStart();
    if (/^\/[a-z0-9_-]*$/i.test(value) || /^\/mcp__[a-z0-9_.-]*$/i.test(value)) {
      return { kind: 'command', value: value.toLowerCase() };
    }
    const argumentMatch = value.match(/^(\/[a-z0-9_-]+)\s+(.*)$/i);
    if (argumentMatch) {
      return { kind: 'argument', command: argumentMatch[1].toLowerCase(), value: argumentMatch[2].toLowerCase() };
    }
    if (!value.startsWith('/')) {
      const raw = elements.prompt.value;
      const cursor = typeof elements.prompt.selectionStart === 'number' ? elements.prompt.selectionStart : raw.length;
      const mention = extractMentionToken(raw.slice(0, cursor));
      if (mention && document.body.dataset.mode === 'task' && !document.body.classList.contains('task-no-project')) {
        return { kind: 'mention', start: mention.start, end: cursor, query: mention.query };
      }
    }
    return null;
  }

  function closeSlashCommands() {
    elements.slashCommandMenu.hidden = true;
    elements.slashCommandMenu.setAttribute('aria-hidden', 'true');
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
    if (!definition) return;
    if (definition.insertRange) {
      const raw = elements.prompt.value;
      const { start, end, text } = definition.insertRange;
      elements.prompt.value = raw.slice(0, start) + text + raw.slice(end);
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
      insertRange: { start: queryInfo.start, end: queryInfo.end, text: '@' + filePath + ' ' },
      custom: false,
    }));
    renderSlashMenuNodes();
  }

  function renderSlashMenuNodes() {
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
    syncSlashCommandSelection();
  }

  function renderSlashCommands() {
    const query = slashCommandQuery();
    if (query === null || state.busy) {
      closeSlashCommands();
      return;
    }
    if (query.kind === 'mention') {
      if (cachedWorkspaceFiles.length) applyMentionMatches(query, cachedWorkspaceFiles);
      const seq = ++mentionCompletionSeq;
      if (mentionCompletionTimer) window.clearTimeout(mentionCompletionTimer);
      mentionCompletionTimer = window.setTimeout(async () => {
        try {
          const result = await api('completions', { query: { query: query.query } });
          if (seq !== mentionCompletionSeq) return;
          const active = slashCommandQuery();
          if (!active || active.kind !== 'mention' || state.busy) return;
          if (Array.isArray(result.files)) {
            if (!query.query) cachedWorkspaceFiles = result.files;
            applyMentionMatches(active, result.files);
          }
        } catch {
          // Ignore transient completion errors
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
