import { createReplyReplay } from "./conversation/ReplyReplay.js";
import { appendQuotedLines } from "./conversation/MessageQuote.js";
import { createCodeHighlighter, createCodeRenderer } from "./conversation/CodeBlock.js";
import { createUserMessageEditor } from "./conversation/UserMessageEditor.js";
import { renderUiIcon } from "./WebUiIcon.js";
import { createReplyReveal, planReplyReveal } from "./WebUiReplyReveal.js";

/** Consume only a confirmed history prefix, including prefixes spanning several stream frames. */
export function consumeSavedPrefix(
  streaming: { savedText?: string; savedThinking?: string },
  chunk: string,
  key: "savedText" | "savedThinking",
): string {
  const saved = streaming[key];
  if (!saved || !chunk) return chunk;
  if (saved.startsWith(chunk)) {
    streaming[key] = saved.slice(chunk.length);
    return "";
  }
  streaming[key] = "";
  return chunk.startsWith(saved) ? chunk.slice(saved.length) : chunk;
}

function findStreamingToolCard(
  streaming: { root: HTMLElement; savedMessageId?: string },
  tools: Map<string, HTMLElement>,
  id: string,
) {
  const previous = tools.get(id);
  if (!previous || previous.isConnected) return previous;
  const saved = streaming.root.closest("article.message.assistant");
  if (!(saved instanceof HTMLElement) || saved.dataset.messageId !== streaming.savedMessageId)
    return;
  const card = Array.from(saved.querySelectorAll<HTMLElement>(".tool-card")).find(node =>
    node.dataset.toolId === id
  );
  if (card) tools.set(id, card);
  return card;
}

// WebKit can route a key repeat to the previous scroller after focus moves.
// Only handle unmodified horizontal keys on the reading region itself.
function scrollReadingRegion(event: KeyboardEvent) {
  if (
    event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey
    || event.metaKey || event.shiftKey
    || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
  ) return;
  const region = event.target;
  if (
    !(region instanceof HTMLElement) || !region.matches(".table-scroll, .code-viewport")
    || region.scrollWidth <= region.clientWidth
  ) return;
  event.preventDefault();
  region.scrollLeft += event.key === "ArrowRight" ? 40 : -40;
}

/** Rich-text, message history, and streaming response rendering. */
export const WEB_UI_CLIENT_MESSAGES_SCRIPT = String
  .raw`  const consumeSavedPrefix = (${consumeSavedPrefix.toString()});
  const findStreamingToolCard = (${findStreamingToolCard.toString()});
  const replyReveal = (${createReplyReveal.toString()})(
    state, (${planReplyReveal.toString()}), renderRichText, () => scrollToBottom(false)
  );
  elements.messages.addEventListener('pointerdown', replyReveal.finish, true);
  elements.messages.addEventListener('keydown', (${scrollReadingRegion.toString()}));
  document.addEventListener('visibilitychange', replyReveal.finish);
  function appendInline(parent, text) {
    const pattern = /(\u0060[^\u0060\n]+\u0060|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\s][^*\n]*\*|(?<![A-Za-z0-9_])_[^_\n]+_(?![A-Za-z0-9_])|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g;
    let cursor = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      if (match.index > cursor) parent.append(document.createTextNode(text.slice(cursor, match.index)));
      const token = match[0];
      if (token.startsWith('\u0060')) {
        const code = document.createElement('code');
        code.textContent = token.slice(1, -1);
        parent.append(code);
      } else if (token.startsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.append(strong);
      } else if (token.startsWith('~~')) {
        const removed = document.createElement('del');
        removed.textContent = token.slice(2, -2);
        parent.append(removed);
      } else if (token.startsWith('*') || token.startsWith('_')) {
        const emphasis = document.createElement('em');
        emphasis.textContent = token.slice(1, -1);
        parent.append(emphasis);
      } else {
        const split = token.lastIndexOf('](');
        const link = document.createElement('a');
        link.textContent = token.slice(1, split);
        link.href = token.slice(split + 2, -1);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        parent.append(link);
      }
      cursor = match.index + token.length;
    }
    if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
  }

  function splitMarkdownTableRow(line) {
    const normalized = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    return normalized.split('|').map((cell) => cell.trim());
  }

  function isMarkdownTableDivider(line, expectedColumns) {
    const cells = splitMarkdownTableRow(line);
    return cells.length === expectedColumns
      && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
  }

  function createMarkdownTable(headerCells, bodyRows) {
    const viewport = document.createElement('div');
    viewport.className = 'table-scroll';
    viewport.tabIndex = 0;
    viewport.setAttribute('role', 'region');
    viewport.setAttribute('aria-label', copy.table);
    const table = document.createElement('table');
    table.className = 'rich-table';
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const cellText of headerCells) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      appendInline(cell, cellText);
      headRow.append(cell);
    }
    head.append(headRow);
    const body = document.createElement('tbody');
    for (const row of bodyRows) {
      const rowElement = document.createElement('tr');
      for (const cellText of row) {
        const cell = document.createElement('td');
        appendInline(cell, cellText);
        rowElement.append(cell);
      }
      body.append(rowElement);
    }
    table.append(head, body);
    viewport.append(table);
    return viewport;
  }

  function renderPlainBlocks(parent, text) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let paragraph = [];
    let list = null;
    let listType = '';

    const flushParagraph = () => {
      if (!paragraph.length) return;
      const node = document.createElement('p');
      paragraph.forEach((line, index) => {
        if (index) node.append(document.createElement('br'));
        appendInline(node, line);
      });
      parent.append(node);
      paragraph = [];
    };

    const flushList = () => {
      if (list) parent.append(list);
      list = null;
      listType = '';
    };

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const tableHeader = line.includes('|') ? splitMarkdownTableRow(line) : [];
      if (
        tableHeader.length > 1
        && index + 1 < lines.length
        && isMarkdownTableDivider(lines[index + 1], tableHeader.length)
      ) {
        flushParagraph();
        flushList();
        const rows = [];
        index += 2;
        while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
          const row = splitMarkdownTableRow(lines[index]);
          if (row.length !== tableHeader.length) break;
          rows.push(row);
          index += 1;
        }
        parent.append(createMarkdownTable(tableHeader, rows));
        index -= 1;
        continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      const bullet = line.match(/^\s*[-*]\s+(.+)$/);
      const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/);
      const quote = line.startsWith('>');
      if (!line.trim()) {
        flushParagraph();
        flushList();
      } else if (heading) {
        flushParagraph();
        flushList();
        const node = document.createElement('h' + heading[1].length);
        appendInline(node, heading[2]);
        parent.append(node);
      } else if (bullet || ordered) {
        flushParagraph();
        const nextType = bullet ? 'ul' : 'ol';
        if (!list || listType !== nextType) {
          flushList();
          list = document.createElement(nextType);
          listType = nextType;
        }
        const item = document.createElement('li');
        appendInline(item, (bullet || ordered)[1]);
        list.append(item);
      } else if (quote) {
        flushParagraph();
        flushList();
        index = (${appendQuotedLines.toString()})(parent, lines, index, appendInline);
      } else {
        flushList();
        paragraph.push(line);
      }
    }
    flushParagraph();
    flushList();
  }

  const createCodeBlock = (${createCodeRenderer.toString()})(
    copy, showToast, (${createCodeHighlighter.toString()})()
  );

  function repairStreamingInlineTail(text) {
    const lastBreak = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
    const prefix = text.slice(0, lastBreak + 1);
    const tail = text.slice(lastBreak + 1);
    const openMarkers = [];
    for (const marker of ['\u0060', '**', '~~']) {
      let cursor = 0;
      let count = 0;
      let lastMarker = -1;
      while (cursor < tail.length) {
        const markerIndex = tail.indexOf(marker, cursor);
        if (markerIndex === -1) break;
        count += 1;
        lastMarker = markerIndex;
        cursor = markerIndex + marker.length;
      }
      if (count % 2 === 1 && tail.slice(lastMarker + marker.length).trim()) {
        openMarkers.push({ marker, index: lastMarker });
      }
    }
    openMarkers.sort((left, right) => right.index - left.index);
    return prefix + tail + openMarkers.map((entry) => entry.marker).join('');
  }

  function renderRichText(container, value, streaming) {
    const text = String(value || '');
    const output = document.createDocumentFragment();
    const fence = /\u0060\u0060\u0060([^\n\u0060]*)\n?([\s\S]*?)\u0060\u0060\u0060/g;
    let cursor = 0;
    let match;
    while ((match = fence.exec(text)) !== null) {
      if (match.index > cursor) renderPlainBlocks(output, text.slice(cursor, match.index));
      output.append(createCodeBlock(match[1].trim(), match[2].replace(/\n$/, ''), streaming));
      cursor = match.index + match[0].length;
    }
    const tail = text.slice(cursor);
    const openFence = streaming
      ? tail.match(/\u0060\u0060\u0060([^\n\u0060]*)\n?([\s\S]*)$/)
      : null;
    if (openFence && openFence.index !== undefined) {
      if (openFence.index > 0) renderPlainBlocks(output, tail.slice(0, openFence.index));
      output.append(createCodeBlock(openFence[1].trim(), openFence[2], true));
    } else if (tail) {
      renderPlainBlocks(output, streaming ? repairStreamingInlineTail(tail) : tail);
    }
    container.replaceChildren(output);
  }

  function isBatchableTool(block) {
    return isBatchableToolBlock(block);
  }

  function createToolBatch(blocks) {
    const isSearch = blocks.every((block) => isWebSearchToolName(block.name));
    const root = document.createElement('details');
    root.className = 'tool-batch is-success' + (isSearch ? ' is-search-group' : '');
    const summary = document.createElement('summary');
    summary.className = 'tool-batch-summary';
    const status = document.createElement('span');
    status.className = 'tool-status';
    status.innerHTML = renderToolStatusIcon(isSearch ? 'web_search' : blocks[0]?.name, false, true);
    const label = document.createElement('strong');
    label.textContent = isSearch ? displayToolName('web_search') : copy.toolBatch;
    const names = isSearch
      ? [...new Set(blocks.map((block) => formatToolRowContext(block)).filter(Boolean))]
      : [...new Set(blocks.map((block) => displayToolName(block.name)))];
    const context = document.createElement('span');
    context.className = 'tool-context';
    context.textContent = names.slice(0, isSearch ? 2 : 3).join(' · ');
    const count = document.createElement('span');
    count.className = 'tool-batch-count';
    count.textContent = '×' + blocks.length;
    const chevron = document.createElement('span');
    chevron.className = 'tool-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '›';
    summary.append(status, label, context, count, chevron);
    const body = document.createElement('div');
    body.className = 'tool-batch-body';
    blocks.forEach((block) => body.append(createToolCard(block)));
    root.append(summary, body);
    summary.setAttribute('aria-label', label.textContent + ' · ' + blocks.length);
    summary.setAttribute('aria-expanded', 'false');
    root.addEventListener('toggle', () => {
      summary.setAttribute('aria-expanded', String(root.open));
    });
    return root;
  }

  function createToolCard(block) {
    const root = document.createElement('details');
    const summary = document.createElement('summary');
    summary.className = 'tool-card-summary';
    summary.setAttribute('role', 'button');
    const status = document.createElement('span');
    status.className = 'tool-status';
    const label = document.createElement('strong');
    label.className = 'tool-name';
    const context = document.createElement('span');
    context.className = 'tool-context';
    const outcome = document.createElement('span');
    outcome.className = 'tool-outcome';
    const chevron = document.createElement('span');
    chevron.className = 'tool-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '›';
    const detail = document.createElement('pre');
    detail.className = 'tool-detail';
    summary.append(status, label, context, outcome, chevron);
    root.append(summary, detail);
    summary.addEventListener('click', (event) => {
      if (!root.classList.contains('has-detail')) event.preventDefault();
    });
    root.addEventListener('toggle', () => {
      summary.setAttribute('aria-expanded', String(root.open));
    });
    updateToolCard(root, block);
    return root;
  }

  function syncToolApproval(root) {
    const pending = state.pendingApproval;
    const waiting = pending?.toolCallId && pending.toolCallId === root.dataset.toolId;
    root.hidden = Boolean(waiting && root.classList.contains('is-running'));
  }

  function updateToolCard(root, block) {
    const isError = Boolean(block.isError || block.status === 'error');
    const isDone = block.status === 'success' || block.type === 'tool_result';
    const isSearch = isWebSearchToolName(block.name);
    const detailText = String(block.detail || '').trim();
    const media = block.name === 'generate_image' || block.name === 'generate_video';
    const uncertain = block.recovery === "execution_unknown" || isError && media && /^(?:HTTP [0-9]{3}\. )?Generation or saving unconfirmed\. Check the provider before any paid retry\.$/.test(detailText || block.summary);
    root.className = 'tool-card' + (isSearch ? ' is-search-tool' : '') + (uncertain ? ' is-uncertain' : isError ? ' is-error' : isDone ? ' is-success' : ' is-running');
    root.dataset.toolId = block.id || '';
    root.toggleAttribute('data-media-request', media);
    syncToolApproval(root);
    const status = root.querySelector('.tool-status');
    const label = root.querySelector('.tool-name');
    const context = root.querySelector('.tool-context');
    const outcome = root.querySelector('.tool-outcome');
    const detail = root.querySelector('.tool-detail');
    if (status) status.innerHTML = renderToolStatusIcon(block.name, isError, isDone);
    label.textContent = displayToolName(block.name);
    const clean = (value) => value.replace(/^(?:path|pattern|query|url):\s*/i, '').trim();
    const preview = clean(formatToolRowContext(block));
    let extra = detailText;
    if (uncertain && !media) extra = stageCopy('Check the result before retrying. This action may already have run.', '操作可能已执行，请先核对结果再重试。', '操作可能已執行，請先核對結果再重試。');
    else if (uncertain) {
      const code = (detailText || block.summary || '').match(/^HTTP [0-9]{3}/)?.[0];
      extra = [code, stageCopy('Generation or saving could not be confirmed. Check the provider before retrying to avoid a second charge.', '无法确认是否已生成或保存。请先向服务商核对结果，避免重试时重复扣费。', '無法確認是否已生成或儲存。請先向服務商核對結果，避免重試時重複扣費。')].filter(Boolean).join(' · ');
    } else if (!isError && clean(detailText) === preview) {
      extra = '';
    }
    context.textContent = isError ? '' : preview;
    context.title = context.textContent;
    context.hidden = !context.textContent;
    outcome.textContent = block.recovery === 'not_started' ? stageCopy('Not started · can retry','未执行 · 可重试','未執行 · 可重試') : uncertain ? stageCopy('Result unconfirmed','结果未确认','結果未確認') : isError ? copy.error : isDone ? copy.done : copy.running;
    // Keep the original error accessible even if only its summary survived a reload.
    if (isError && !extra) extra = preview;
    root.querySelector('.check-media-result')?.remove();
    if (uncertain && media) {
      const check = document.createElement('button');
      check.type = 'button';
      check.className = 'check-media-result';
      check.textContent = stageCopy('Check outputs', '查看产物', '查看產物');
      check.onclick = () => {
        if (!byId('artifactsTab').hidden) return setWorkbench('artifacts');
        showToast(stageCopy('No saved outputs here yet. Check the provider before retrying.', '本次对话暂无已保存的产物，请先核对服务商的生成记录再重试。', '本次對話暫無已儲存的產物，請先核對服務商的生成紀錄再重試。'), 'warning');
      };
      root.append(check);
    }
    detail.textContent = extra;
    detail.hidden = !extra;
    root.classList.toggle('has-detail', Boolean(extra));
    if (!extra) root.open = false;
    const summary = root.querySelector('summary');
    summary.tabIndex = extra ? 0 : -1;
    summary.setAttribute('aria-expanded', String(root.open));
    summary.setAttribute('aria-label', [label.textContent, context.textContent, outcome.textContent].filter(Boolean).join(' · '));
  }

  function upsertStreamingTool(payload, status) {
    if (!state.streaming) return;
    if (state.streaming.progress) state.streaming.progress.hidden = true;
    state.streaming.thinkingRoot?.classList.remove('is-thinking');
    const id = String(payload.toolCallId || payload.toolName || 'tool');
    const block = { type: 'tool', id, name: payload.toolName || copy.tool, status, detail: payload.error || payload.detail || payload.explanation || '', summary: payload.display || '', isError: status === 'error' };
    desk.tool(block);
    let card = findStreamingToolCard(state.streaming, state.streamingTools, id);
    if (card) { updateToolCard(card, block); } else {
      card = createToolCard(block);
      state.streamingTools.set(id, card);
      mountStreamingToolCard(state.streaming, card, block, createToolBatch);
    }
    if (state.stickToBottom) scrollToBottom();
  }

  function appendStreamingDiff(payload) {
    if (!state.streaming || !payload || !payload.diff) return;
    const block = createCodeBlock('diff ' + (payload.filePath || ''), payload.diff, false);
    const textBody = state.streaming.textBody;
    if (textBody && textBody.parentNode === state.streaming.content) {
      state.streaming.content.insertBefore(block, textBody);
    } else {
      state.streaming.content.append(block);
    }
    if (state.stickToBottom) scrollToBottom();
  }

  function progressThinkingLabel() {
    if (document.body.dataset.mode !== 'chat') return copy.thinking;
    return language === 'en' ? 'Thinking…' : '正在思考…';
  }

  const replyReplay = (${createReplyReplay.toString()})({
    api, state, blocked: value => isControlCommand(value) || !!localComposerAction(value,document.body.dataset.mode),
    send: (text,replay) => submitTurn(text,{restoreDraft:elements.prompt.value,replay}),
    invalid: () => showToast(stageCopy('Original message unavailable. Nothing sent.', '原消息不可用，未发送。','原訊息無法使用，未傳送。'),'warning'),
  });
  function replyFailureNotice(message) {
    const notice = document.createElement('div');
    notice.className = 'reply-failure';
    notice.setAttribute('role', 'status');
    const reason = document.createElement('span');
    const provider = message.keyProvider && providerAuth.builtinName(message.keyProvider);
    reason.textContent = provider && message.missingKey
      ? provider + (language === 'en' ? ' is not connected.' : chinese(' 尚未连接。', ' 尚未連接。'))
      : message.failureMessage;
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'message-action';
    const previous = message.retryable && message.turnId && message.position === state.messageTotal - 1
      && Array.from(state.messageCache.values()).find(item => item.position === message.position - 1);
    const retry = previous && previous.role === 'user' && previous.turnId === message.turnId
      && previous.text && !isControlCommand(previous.text);
    if (retry) {
      action.textContent = language === 'en' ? 'Retry' : chinese('重试', '重試');
      action.addEventListener('click', () => {
        if (state.busy || message.position !== state.messageTotal - 1) return;
        void replyReplay.retry(message);
      });
    } else if (message.quotaAccount) {
      const hearth = message.quotaAccount === 'hearth';
      action.textContent = hearth ? (language === 'en' ? 'Check balance' : chinese('查看余额', '查看餘額'))
        : (language === 'en' ? 'Switch model' : chinese('切换模型', '切換模型'));
      action.addEventListener('click', () => {
        if (!hearth) return modelPicker.open();
        openModelSettings(action);
        (byId('hearthBalance') || byId('hearthSignIn')).focus();
      });
    } else {
      action.textContent = !provider ? (language === 'en' ? 'Model settings' : chinese('模型设置', '模型設定'))
        : message.missingKey ? (language === 'en' ? 'Add key' : chinese('添加密钥', '新增金鑰'))
        : (language === 'en' ? 'Check key' : chinese('检查密钥', '檢查金鑰'));
      action.addEventListener('click', () => {
        openModelSettings(action);
        if (provider && !state.busy) providerAuth.openKeyEditor(message.keyProvider);
      });
    }
    notice.append(reason, action);
    return notice;
  }

  function createMessage(message, streaming) {
    const role = message.role === 'user' ? 'user' : 'assistant';
    const root = document.createElement('article');
    root.className = 'message ' + role;
    root.dataset.messageId = message.id || '';
    const content = document.createElement('div');
    content.className = 'message-content';
    root.append(content);
    let progress = null;
    let progressLabel = null;
    if (role === 'assistant') {
      root.setAttribute('aria-label', copy.assistant);
      if (['aborted', 'failed', 'interrupted'].includes(message.completionStatus)) {
        const outcome = document.createElement('div');
        outcome.className = message.failureMessage ? 'message-outcome reply-failed' : 'message-outcome';
        outcome.textContent = message.completionStatus === 'interrupted'
          ? (language === 'en' ? 'Reply interrupted' : chinese('回答已中断', '回答已中斷'))
          : message.completionStatus === 'aborted' ? copy.stopped
          : message.failureMessage ? (language === 'en' ? 'Reply failed' : chinese('回复失败', '回覆失敗'))
          : copy.failed;
        content.append(outcome);
      }
      if (streaming) {
        progress = document.createElement('div');
        progress.className = 'message-progress is-running';
        progress.setAttribute('role', 'status');
        progress.setAttribute('aria-live', 'polite');
        const indicator = document.createElement('span');
        indicator.className = 'message-progress-indicator';
        indicator.innerHTML = renderOvenThinkSvg();
        progressLabel = document.createElement('span');
        progressLabel.textContent = progressThinkingLabel();
        progress.append(indicator, progressLabel);
        content.append(progress);
      }
    }

    let textBody = null;
    let thinkingBody = null;
    const blocks = Array.isArray(message.blocks) && message.blocks.length
      ? message.blocks
      : [{ type: 'text', text: message.text || '' }];
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      const block = blocks[blockIndex];
      if (!streaming && isBatchableTool(block)) {
        const sequence = [block];
        while (blockIndex + 1 < blocks.length && isBatchableTool(blocks[blockIndex + 1])) {
          sequence.push(blocks[blockIndex + 1]);
          blockIndex += 1;
        }
        if (shouldFoldToolSequence(sequence)) {
          content.append(createToolBatch(sequence));
          continue;
        }
        sequence.forEach((item) => content.append(createToolCard(item)));
        continue;
      }
      if (block.type === 'text' && block.text) {
        const body = document.createElement('div');
        body.className = 'rich-text' + (streaming ? ' stream-caret' : '');
        const adopted = !streaming && role === 'assistant' && !message.failureMessage &&
          message.position === state.messageTotal - 1 &&
          replyReveal.adopt(body, block.text, message.turnId, message.position);
        if (!adopted) renderRichText(body, block.text, streaming);
        content.append(body);
        textBody = body;
      } else if (block.type === 'thinking') {
        const thinking = createThinkingBlock(block.text || '', false);
        content.append(thinking.root);
        thinkingBody = thinking.body;
      } else if (block.type === 'image') {
        const attachment = document.createElement('span');
        attachment.className = 'message-attachment';
        attachment.textContent = '▧ ' + (block.name || 'image');
        attachment.setAttribute("aria-description", block.mediaType || 'image');
        content.append(attachment);
      } else if (block.type === 'tool') {
        content.append(createToolCard(block));
      }
    }
    if (role === 'assistant' && !streaming && message.failureMessage) {
      content.append(replyFailureNotice(message));
    }
    const responseText = streaming ? '' : blocks
      .filter((block) => block.type === 'text' && block.text)
      .map((block) => block.text)
      .join('\n\n');
    if (role === 'user' && responseText.trim()) {
      root.dataset.rawText = responseText.trim();
      appendEditAction(content, root, message, root.dataset.rawText);
    }
    if (!textBody && streaming) {
      textBody = document.createElement('div');
      textBody.className = 'rich-text stream-caret';
      textBody.hidden = true;
      content.append(textBody);
    }
    const reply = role === 'assistant'
      ? appendReplyFooter(content, root, message, responseText, streaming)
      : null;
    return { root, content, textBody, thinkingBody, progress, progressLabel, ...reply };
  }

  const appendEditAction = (${createUserMessageEditor.toString()})({
    messagesEl: elements.messages,
    promptEl: elements.prompt,
    editIconHtml: '${renderUiIcon("edit")}',
    isBusy: () => state.busy,
    copy,
    updateSession: (...args) => typeof updateSession === 'function' ? updateSession(...args) : true,
    submitTurn: (...args) => typeof submitTurn === 'function' ? submitTurn(...args) : undefined,
    showToast,
    formatError: formatActionableError,
  });

  function setReplyModel(badge, model) {
    if (!badge || !model) return;
    badge.title = model;
    badge.textContent = modelPicker.displayName(model);
  }

  // Keep metadata out of the copy payload and after any generated media.
  function appendReplyFooter(content, root, message, responseText, streaming) {
    const footer = document.createElement('div');
    footer.className = 'message-actions';
    if (!streaming) appendReplyActions(footer, root, message, responseText);
    let modelBadge = null;
    if (message.model || streaming) {
      modelBadge = document.createElement('span');
      modelBadge.className = 'message-model';
      setReplyModel(modelBadge, message.model);
      footer.append(modelBadge);
    }
    if (message.createdAt) {
      const time = document.createElement('time');
      time.className = 'message-timestamp';
      time.dateTime = message.createdAt;
      time.textContent = formatTime(message.createdAt);
      footer.append(time);
    }
    if (footer.childElementCount) content.append(footer);
    return { footer, modelBadge };
  }

  function appendReplyActions(actions, root, message, responseText) {
    const copyResponse = document.createElement('button');
    copyResponse.type = 'button';
    copyResponse.className = 'message-action';
    copyResponse.setAttribute('aria-label', copy.copyResponse);
    copyResponse.title = copy.copyResponse;
    copyResponse.innerHTML = '${renderUiIcon("copy")}';
    copyResponse.addEventListener('click', async () => {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(responseText);
        else { const a = document.createElement('textarea'); a.value = responseText; a.style.position = 'fixed'; a.style.opacity = '0'; document.body.append(a); a.select(); document.execCommand('copy'); a.remove(); }
        copyResponse.innerHTML = '${renderUiIcon("check")}';
        copyResponse.title = language === 'en' ? 'Copied' : chinese('已复制', '已複製');
        copyResponse.setAttribute('aria-label', copyResponse.title);
        copyResponse.classList.add('is-copied');
        window.clearTimeout(copyResponse._t);
        copyResponse._t = window.setTimeout(() => {
          if (!copyResponse.isConnected) return;
          copyResponse.title = copy.copyResponse;
          copyResponse.setAttribute('aria-label', copy.copyResponse);
          copyResponse.innerHTML = '${renderUiIcon("copy")}';
          copyResponse.classList.remove('is-copied');
        }, 1400);
      } catch (error) { showToast(String(error), 'error'); }
    });
    const regenerateResponse = document.createElement('button');
    regenerateResponse.type = 'button';
    regenerateResponse.className = 'message-action';
    regenerateResponse.setAttribute('aria-label', copy.regenerate);
    regenerateResponse.title = copy.regenerate;
    regenerateResponse.innerHTML = '${renderUiIcon("retry")}';
    regenerateResponse.addEventListener('click', () => void replyReplay.retry(message));
    if (responseText) actions.append(copyResponse);
    actions.append(regenerateResponse);
    if (typeof forkUi !== 'undefined') forkUi.appendMessageButton(actions, message);
  }

  function renderControlTurn(entry) {
    const root = document.createElement('article');
    root.className = 'control-turn is-' + entry.status;
    root.dataset.controlTurnId = entry.id;
    root.setAttribute('role', 'status');
    const indicator = document.createElement('span');
    indicator.className = 'control-turn-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    const command = document.createElement('code');
    command.textContent = entry.prompt;
    const label = document.createElement('span');
    label.className = 'control-turn-label';
    label.textContent = entry.status === 'running'
      ? copy.running
      : entry.status === 'failed'
        ? copy.error
        : entry.status === 'aborted'
          ? copy.stopped
          : copy.done;
    root.append(indicator, command, label);
    return root;
  }

  function upsertControlTurn(id, prompt, status, reveal) {
    const previous = state.controlTurns.get(id);
    const entry = {
      id,
      prompt,
      status,
      createdAt: previous ? previous.createdAt : new Date().toISOString(),
    };
    state.controlTurns.set(id, entry);
    const existing = elements.messages.querySelector('[data-control-turn-id="' + id + '"]');
    const next = renderControlTurn(entry);
    if (existing) existing.replaceWith(next);
    else elements.messages.append(next);
    setEmptyState();
    if (reveal) {
      state.stickToBottom = true;
      scrollToBottom(true);
    } else {
      updateMessageNavigation();
    }
  }

  function createStreamingTurn(prompt, turnId) {
    replyReveal.finish();
    cancelScheduledStreamFlush();
    if (prompt) {
      elements.messages.append(createMessage({
        id: 'optimistic-user-' + turnId,
        role: 'user',
        text: prompt,
        createdAt: new Date().toISOString(),
      }, false).root);
    }
    const streaming = createMessage({
      id: 'streaming-' + turnId,
      role: 'assistant',
      text: '',
      createdAt: new Date().toISOString(),
      model: state.status && state.status.activeModel || '',
    }, true);
    elements.messages.append(streaming.root);
    state.streaming = streaming;
    renderTurnStatus();
    state.streamingTurnId = turnId;
    state.streamingTools.clear();
    state.streamText = '';
    state.pendingDelta = '';
    state.pendingThinking = '';
    state.lastStreamRenderAt = 0;
    setEmptyState();
    state.stickToBottom = true;
    scrollToBottom(true);
  }

  function ensureStreamingTurn(turnId) {
    if (state.streaming && state.streamingTurnId === turnId) return;
    if (state.streaming) state.streaming.root.remove();
    createStreamingTurn('', turnId);
  }

  function completeStreamingTurnVisual() {
    cancelScheduledStreamFlush();
    flushStream();
    if (!state.streaming) return;
    if (state.streamText && !replyReveal.adopt(state.streaming.textBody, state.streamText, state.streamingTurnId)) {
      renderRichText(state.streaming.textBody, state.streamText, false);
    }
    if (state.streaming.progress) state.streaming.progress.hidden = true;
    state.streaming.root.querySelectorAll('.is-streaming').forEach((node) => {
      node.classList.remove('is-streaming');
    });
    state.streaming.root.querySelectorAll('.thinking-block.is-thinking').forEach((node) => {
      node.classList.remove('is-thinking');
    });
    state.streaming = null;
    state.streamingTurnId = null;
    state.streamingTools.clear();
    state.streamText = '';
    state.pendingDelta = '';
    state.pendingThinking = '';
  }

  function setStreamingProgress(label, kind) {
    if (!state.streaming || !state.streaming.progress || !state.streaming.progressLabel) return;
    if (
      (kind || 'running') === 'running'
      && (state.streaming.thinkingRoot?.classList.contains('is-thinking')
        || (state.streaming.textBody && !state.streaming.textBody.hidden))
    ) {
      return;
    }
    state.streaming.progress.hidden = false;
    state.streaming.progress.className = 'message-progress is-' + (kind || 'running');
    state.streaming.progressLabel.textContent = label || copy.working;
    scrollToBottom(false);
  }

  function setStreamingModel(model) {
    setReplyModel(state.streaming?.modelBadge, model);
  }

  function flushStream() {
    if (state.streamFlushTimer) clearTimeout(state.streamFlushTimer);
    state.streamFlushTimer = 0;
    state.animationFrame = 0;
    if (!state.streaming) return;
    state.pendingDelta = consumeSavedPrefix(state.streaming, state.pendingDelta, 'savedText');
    state.pendingThinking = consumeSavedPrefix(state.streaming, state.pendingThinking, 'savedThinking');
    if (state.pendingDelta) {
      state.streamText += state.pendingDelta;
      state.pendingDelta = '';
      state.streaming.textBody.hidden = false;
      state.streaming.progress.hidden = true;
      state.streaming.root.querySelectorAll('.thinking-block.is-thinking').forEach((node) => {
        node.classList.remove('is-thinking');
      });
      if (!replyReveal.start(state.streaming.textBody, state.streamText, state.streamingTurnId)) {
        renderRichText(state.streaming.textBody, state.streamText, true);
      }
      state.lastStreamRenderAt = performance.now();
    }
    if (state.pendingThinking) {
      let needsGap = false;
      if (!state.streaming.thinkingBody) {
        const thinking = createThinkingBlock('', false);
        thinking.root.classList.add('is-thinking');
        state.streaming.content.insertBefore(thinking.root, state.streaming.textBody);
        state.streaming.thinkingBody = thinking.body;
        state.streaming.thinkingRoot = thinking.root;
      } else if (state.streaming.thinkingRoot && !state.streaming.thinkingRoot.classList.contains('is-thinking')) {
        state.streaming.thinkingRoot.classList.add('is-thinking');
        needsGap = true;
      }
      appendThinkingText(state.streaming.thinkingBody, state.pendingThinking, needsGap);
      state.streaming.progress.hidden = true;
      state.pendingThinking = '';
      state.lastStreamRenderAt = performance.now();
    }
    scrollToBottom(false);
  }

  function streamRenderInterval() {
    if (!state.pendingDelta && state.pendingThinking) return 48;
    const length = state.streamText.length + state.pendingDelta.length;
    if (length > 80000) return 100;
    if (length > 24000) return 64;
    return 32;
  }

  function cancelScheduledStreamFlush() {
    if (state.animationFrame) cancelAnimationFrame(state.animationFrame);
    if (state.streamFlushTimer) clearTimeout(state.streamFlushTimer);
    state.animationFrame = 0;
    state.streamFlushTimer = 0;
  }

  function scheduleStreamFlush() {
    if (state.animationFrame || state.streamFlushTimer) return;
    const elapsed = performance.now() - state.lastStreamRenderAt;
    const delay = state.lastStreamRenderAt ? Math.max(0, streamRenderInterval() - elapsed) : 0;
    if (delay) {
      state.streamFlushTimer = window.setTimeout(() => {
        state.streamFlushTimer = 0;
        state.animationFrame = requestAnimationFrame(flushStream);
      }, delay);
      return;
    }
    state.animationFrame = requestAnimationFrame(flushStream);
  }

`;
