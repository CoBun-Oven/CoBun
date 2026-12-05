const root = document.documentElement;
const sidebar = document.getElementById('sidebar');
const inspector = document.getElementById('inspector');
const resizer = document.getElementById('resizer');
const paletteScrim = document.getElementById('palette-scrim');
const paletteInput = document.getElementById('palette-input');

function setOs(os) {
  root.dataset.os = os;
  document.getElementById('os-mac').classList.toggle('active', os === 'mac');
  document.getElementById('os-win').classList.toggle('active', os === 'win');
  const mod = os === 'mac' ? '⌘' : 'Ctrl+';
  document.getElementById('stage-kbd').textContent = mod + 'K';
  document.querySelectorAll('[data-kbd]').forEach((el) => {
    el.textContent = mod + el.dataset.kbd;
  });
  document.getElementById('status-sandbox').textContent =
    os === 'mac' ? '● 沙箱：macOS Seatbelt' : '● 沙箱：Windows AppContainer';
}

function setTheme(theme) {
  root.dataset.theme = theme;
  document.getElementById('theme-light').classList.toggle('active', theme === 'light');
  document.getElementById('theme-dark').classList.toggle('active', theme === 'dark');
}

function setMode(mode) {
  const isTask = mode === 'task';
  document.getElementById('mode-chat').classList.toggle('active', !isTask);
  document.getElementById('mode-task').classList.toggle('active', isTask);
  document.getElementById('sidebar-task-list').classList.toggle('hidden', !isTask);
  document.getElementById('sidebar-chat-list').classList.toggle('hidden', isTask);
  document.getElementById('titlebar-task-crumb').classList.toggle('hidden', !isTask);
  document.getElementById('titlebar-chat-crumb').classList.toggle('hidden', isTask);
  document.getElementById('view-task').classList.toggle('hidden', !isTask);
  document.getElementById('view-chat').classList.toggle('hidden', isTask);
  document.getElementById('workbench-tabs').classList.toggle('hidden', !isTask);
  document.getElementById('btn-toggle-inspector').classList.toggle('hidden', !isTask);
  document.getElementById('queue-strip').classList.toggle('hidden', !isTask);
  document.getElementById('context-chips').classList.toggle('hidden', !isTask);
  document.getElementById('new-btn-label').textContent = isTask ? '新建任务会话' : '新建对话';
  inspector.classList.toggle('hidden', !isTask);
  resizer.classList.toggle('hidden', !isTask);
}

const toggleSidebar = () => sidebar.classList.toggle('collapsed');

const toggleInspector = () => {
  const willHide = !inspector.classList.contains('hidden');
  inspector.classList.toggle('hidden', willHide);
  resizer.classList.toggle('hidden', willHide);
  document.getElementById('btn-toggle-inspector').classList.toggle('active', !willHide);
};

function selectWorkbenchTab(tabName) {
  if (inspector.classList.contains('hidden')) toggleInspector();
  document.querySelectorAll('#workbench-tabs button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.inspector-body').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.panel !== tabName);
  });
}

document.getElementById('os-mac').addEventListener('click', () => setOs('mac'));
document.getElementById('os-win').addEventListener('click', () => setOs('win'));
document.getElementById('theme-light').addEventListener('click', () => setTheme('light'));
document.getElementById('theme-dark').addEventListener('click', () => setTheme('dark'));
document.getElementById('mode-chat').addEventListener('click', () => setMode('chat'));
document.getElementById('mode-task').addEventListener('click', () => setMode('task'));
document.getElementById('btn-toggle-sidebar').addEventListener('click', toggleSidebar);
document.getElementById('btn-reopen-sidebar').addEventListener('click', toggleSidebar);
document.getElementById('btn-toggle-inspector').addEventListener('click', toggleInspector);

document.querySelectorAll('#workbench-tabs button').forEach((btn) => {
  btn.addEventListener('click', () => selectWorkbenchTab(btn.dataset.tab));
});

const reviewCard = document.getElementById('review-card');
document.getElementById('btn-keep').addEventListener('click', () => {
  reviewCard.className = 'review-card resolved';
  document.getElementById('review-title').textContent = '✔ 已保留改动并触发验证';
  document.getElementById('review-desc').textContent =
    '2 个文件已确认保留，正在运行 pnpm test:webui，验证结果可在右侧「验证」面板查看。';
  const actions = document.getElementById('review-actions');
  actions.textContent = '';
  const verifyBtn = document.createElement('button');
  verifyBtn.className = 'btn-link';
  verifyBtn.type = 'button';
  verifyBtn.textContent = '查看验证结果 →';
  verifyBtn.addEventListener('click', () => selectWorkbenchTab('verify'));
  actions.appendChild(verifyBtn);
  document.getElementById('sidebar-pending-dot').className = 'status-dot done';
  document.getElementById('sidebar-pending-tag').classList.add('hidden');
  const tag = document.getElementById('verify-status-tag');
  tag.className = 'tag-ok';
  tag.textContent = '通过 · 2.8s';
  document.getElementById('diff-badge').textContent = '0';
});

document.getElementById('btn-revert').addEventListener('click', () => {
  reviewCard.className = 'review-card reverted';
  document.getElementById('review-title').textContent = '已从检查点 #14 回退本次改动';
  document.getElementById('review-desc').textContent =
    '工作区文件已还原到编辑前状态，你可以直接补充要求重新生成。';
  document.getElementById('review-actions').textContent = '';
  document.getElementById('sidebar-pending-dot').className = 'status-dot done';
  document.getElementById('sidebar-pending-tag').classList.add('hidden');
  document.getElementById('diff-badge').textContent = '0';
});

document.getElementById('btn-jump-diff').addEventListener('click', () => selectWorkbenchTab('diff'));

let permIdx = 0;
const permModes = [
  { label: '标准沙箱 ▾', danger: false },
  { label: '自动批准只读 ▾', danger: false },
  { label: '⚠ Full Access（宿主权限）▾', danger: true }
];
document.getElementById('btn-perm').addEventListener('click', (e) => {
  permIdx = (permIdx + 1) % permModes.length;
  e.currentTarget.textContent = permModes[permIdx].label;
  e.currentTarget.classList.toggle('danger-mode', permModes[permIdx].danger);
});

document.querySelectorAll('.quick-card').forEach((card) => {
  card.addEventListener('click', () => {
    const input = document.getElementById('composer-input');
    input.value = card.dataset.prompt;
    input.focus();
  });
});

document.querySelectorAll('.chip button').forEach((btn) => {
  btn.addEventListener('click', () => btn.parentElement.remove());
});

let dragging = false;
resizer.addEventListener('mousedown', () => {
  dragging = true;
  resizer.classList.add('dragging');
  document.body.style.cursor = 'col-resize';
});
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const winRect = document.getElementById('app-window').getBoundingClientRect();
  const nextW = Math.min(560, Math.max(300, winRect.right - e.clientX));
  inspector.style.width = nextW + 'px';
});
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  resizer.classList.remove('dragging');
  document.body.style.cursor = '';
});

const openPalette = () => {
  paletteScrim.classList.add('open');
  paletteInput.value = '';
  paletteInput.focus();
};
const closePalette = () => paletteScrim.classList.remove('open');

document.getElementById('btn-open-palette').addEventListener('click', openPalette);
paletteScrim.addEventListener('click', (e) => {
  if (e.target === paletteScrim) closePalette();
});
document.querySelectorAll('.palette-item').forEach((item) => {
  item.addEventListener('click', () => {
    const cmd = item.dataset.cmd;
    if (cmd === 'mode-chat') setMode('chat');
    if (cmd === 'mode-task') setMode('task');
    if (cmd === 'theme') setTheme(root.dataset.theme === 'light' ? 'dark' : 'light');
    if (cmd === 'os') setOs(root.dataset.os === 'mac' ? 'win' : 'mac');
    if (cmd === 'inspector') toggleInspector();
    closePalette();
  });
});

window.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette();
  }
  if (mod && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    toggleSidebar();
  }
  if (mod && e.key === '\\') {
    e.preventDefault();
    toggleInspector();
  }
  if (e.key === 'Escape') closePalette();
});
