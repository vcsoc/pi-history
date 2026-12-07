import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { matchesKey, truncateToWidth, visibleWidth } from '@earendil-works/pi-tui';
import type { ExtensionAPI, SessionEntry, Theme } from '@earendil-works/pi-coding-agent';

interface Component {
  render(width: number): string[];
  handleInput?(data: string): void;
  invalidate(): void;
}

type HistoryRole = 'user' | 'assistant';

interface HistoryItem {
  id: string;
  role: HistoryRole;
  text: string;
  timestamp: number;
}

interface HistoryState {
  items: HistoryItem[];
  cursor: number | null;
  limit: number;
}

const HISTORY_LIMIT = 200;
const HISTORY_VIEW_SIZE = 10;
const HISTORY_STATE_TYPE = 'prompt-history-state';
const HISTORY_FILE_PATH = ['.pi', 'history', 'data.json'];

const trimPreview = (value: string, max = 72) => {
  const prefix = value.slice(0, max * 8);
  const compact = prefix.replace(/\s+/g, ' ').trim();
  return compact.length > max || prefix.length < value.length ? `${compact.slice(0, max - 1).trimEnd()}…` : compact;
};

const pad2 = (value: number) => String(value).padStart(2, '0');
const formatHistoryTimestamp = (timestamp: number) => {
  const date = new Date(timestamp);
  return `${pad2(date.getFullYear() % 100)}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
};

const formatHistoryRole = (role: HistoryRole) => role === 'user' ? 'User' : 'Agent';

const extractText = (content: unknown) => {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (!part || typeof part !== 'object') return '';
      if ('type' in part && part.type === 'text' && 'text' in part && typeof part.text === 'string') return part.text;
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
};

const isValidHistoryLimit = (limit: unknown): limit is number => typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0;
const limitHistory = (items: HistoryItem[], limit = HISTORY_LIMIT) => items.slice(-limit);

const appendHistoryItem = (items: HistoryItem[], role: HistoryRole, text: string, timestamp = Date.now(), limit = HISTORY_LIMIT) => {
  const normalized = text.trim();
  if (!normalized) return limitHistory(items, limit);
  return limitHistory([
    ...items,
    {
      id: `history-${role}-${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
      role,
      text: normalized,
      timestamp
    }
  ], limit);
};

const getHistoryFromEntries = (entries: SessionEntry[], limit = HISTORY_LIMIT) => {
  const items: HistoryItem[] = [];
  for (const entry of entries) {
    if (entry.type !== 'message') continue;
    if (entry.message.role !== 'user' && entry.message.role !== 'assistant') continue;
    const text = extractText(entry.message.content);
    if (!text) continue;
    items.push({
      id: entry.id,
      role: entry.message.role,
      text,
      timestamp: entry.message.timestamp ?? Date.now()
    });
  }
  return limitHistory(items, limit);
};

const formatTranscript = (items: HistoryItem[]) => {
  if (items.length === 0) return 'No conversation history captured yet.';
  return items
    .map((item, index) => {
      const heading = `${index + 1}. [${item.role}] ${new Date(item.timestamp).toLocaleString()}`;
      const lines = item.text.split(/\r?\n/).map((line) => `   ${line}`);
      return [heading, ...lines].join('\n');
    })
    .join('\n\n');
};

const buildExportPath = (cwd: string, input?: string) => {
  const trimmed = input?.trim();
  if (trimmed) return path.resolve(cwd, trimmed);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.resolve(cwd, '.pi-recovery', `prompt-history-${stamp}.md`);
};

const runClipboard = (command: string, args: string[], text: string) => new Promise<boolean>((resolve) => {
  // Clipboard owners may fork and retain inherited pipes; wait for exit, not pipe closure.
  const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  let failed = false;
  const finish = (ok: boolean) => { clearTimeout(timer); resolve(ok); };
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    finish(false);
  }, 1500);
  child.once('error', () => finish(false));
  child.once('exit', (code) => finish(code === 0 && !failed));
  child.stdin!.on('error', () => { failed = true; });
  child.stdin!.end(text);
});

const copyTextToClipboard = async (text: string) => {
  const commands = process.platform === 'win32'
    ? [['clip.exe']]
    : process.platform === 'darwin'
      ? [['pbcopy']]
      : [['wl-copy'], ['xclip', '-selection', 'clipboard'], ['xsel', '--clipboard', '--input']];

  for (const [command, ...args] of commands) {
    if (await runClipboard(command, args, text)) return true;
  }
  return false;
};

const getHistoryDataPath = (cwd: string) => path.resolve(cwd, ...HISTORY_FILE_PATH);

const loadPersistedState = (cwd: string): HistoryState | null => {
  const filePath = getHistoryDataPath(cwd);
  if (!fs.existsSync(filePath)) return null;

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<HistoryState>;
    const limit = isValidHistoryLimit(parsed.limit) ? parsed.limit : HISTORY_LIMIT;
    const items = Array.isArray(parsed.items)
      ? parsed.items
          .filter((item): item is HistoryItem => !!item && typeof item === 'object' && (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string' && typeof item.timestamp === 'number' && typeof item.id === 'string')
          .slice(-limit)
      : [];
    const cursor = typeof parsed.cursor === 'number' && parsed.cursor >= 0 && parsed.cursor < items.length ? parsed.cursor : null;
    return { items, cursor, limit };
  } catch {
    return null;
  }
};

const isRecoverableUserInput = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0 && !trimmed.startsWith('/');
};

const padToWidth = (value: string, width: number) => {
  const remaining = width - visibleWidth(value);
  return remaining > 0 ? value + ' '.repeat(remaining) : value;
};

type HistoryBrowserResult = { selectedIndex: number; action: 'copy' | 'load' } | null;

class HistoryBrowser implements Component {
  private selected = 0;
  private offset = 0;
  private viewSize = HISTORY_VIEW_SIZE;

  constructor(
    private readonly theme: Theme,
    private readonly items: HistoryItem[],
    private readonly done: (result: HistoryBrowserResult) => void,
    private readonly terminalRows: () => number = () => 40
  ) {}

  handleInput(data: string): void {
    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) {
      this.done(null);
      return;
    }

    if (matchesKey(data, 'shift+enter')) {
      this.done({ selectedIndex: this.selected, action: 'load' });
      return;
    }

    if (matchesKey(data, 'enter')) {
      this.done({ selectedIndex: this.selected, action: 'copy' });
      return;
    }

    if (matchesKey(data, 'up')) this.moveSelection(-1);
    else if (matchesKey(data, 'down')) this.moveSelection(1);
    else if (matchesKey(data, 'pageup')) this.moveSelection(-this.viewSize);
    else if (matchesKey(data, 'pagedown')) this.moveSelection(this.viewSize);
    else if (matchesKey(data, 'home')) this.setSelection(0);
    else if (matchesKey(data, 'end')) this.setSelection(this.items.length - 1);
  }

  render(width: number): string[] {
    // Leave room for the editor, footer and browser borders on short terminals.
    this.viewSize = Math.max(1, Math.min(HISTORY_VIEW_SIZE, this.terminalRows() - 12));
    this.setSelection(this.selected);
    const innerWidth = Math.max(1, width - 2);
    const visibleItems = this.items.slice(this.offset, this.offset + this.viewSize);
    const lines = [
      this.theme.fg('dim', `Showing ${this.offset + 1}-${this.offset + visibleItems.length} of ${this.items.length}`),
      ''
    ];

    for (let index = 0; index < this.viewSize; index++) {
      const item = visibleItems[index];
      if (!item) {
        lines.push('');
        continue;
      }

      const absoluteIndex = this.offset + index;
      const timestamp = formatHistoryTimestamp(item.timestamp);
      const role = `[${formatHistoryRole(item.role)}]`;
      const prefix = `${timestamp} ${role} `;
      const previewWidth = Math.max(12, innerWidth - visibleWidth(prefix));
      const preview = trimPreview(item.text, previewWidth);
      const line = truncateToWidth(`${prefix}${preview}`, innerWidth);
      lines.push(absoluteIndex === this.selected ? this.theme.fg('accent', line) : line);
    }

    lines.push('', this.theme.fg('dim', '↑/↓ scroll · PgUp/PgDn jump · Enter copy · Shift+Enter load · Esc close'));
    return this.box(lines, width, 'Conversation history');
  }

  invalidate(): void {}

  private moveSelection(delta: number) {
    this.setSelection(this.selected + delta);
  }

  private setSelection(index: number) {
    this.selected = Math.max(0, Math.min(this.items.length - 1, index));
    if (this.selected < this.offset) this.offset = this.selected;
    if (this.selected >= this.offset + this.viewSize) this.offset = this.selected - this.viewSize + 1;
  }

  private box(lines: string[], width: number, title: string) {
    const innerWidth = Math.max(1, width - 2);
    const titleText = ` ${title} `;
    const titleWidth = visibleWidth(titleText);
    const left = '─'.repeat(Math.max(0, Math.floor((innerWidth - titleWidth) / 2)));
    const right = '─'.repeat(Math.max(0, innerWidth - titleWidth - left.length));
    return [
      this.theme.fg('border', `╭${left}`) + this.theme.fg('accent', titleText) + this.theme.fg('border', `${right}╮`),
      ...lines.map((line) => this.theme.fg('border', '│') + padToWidth(truncateToWidth(line, innerWidth), innerWidth) + this.theme.fg('border', '│')),
      this.theme.fg('border', `╰${'─'.repeat(innerWidth)}╯`)
    ].map((line) => truncateToWidth(line, Math.max(0, width)));
  }
}

const renderWidget = (theme: any, state: HistoryState, width: number) => {
  if (state.items.length === 0) return [truncateToWidth(theme.fg('dim', `history: 0/${state.limit}`), width)];
  const item = state.cursor === null ? state.items[state.items.length - 1] : state.items[state.cursor];
  const preview = trimPreview(item?.text ?? '', 96);
  const color = item?.role === 'user' ? 'userMessageText' : 'text';
  return [truncateToWidth(theme.fg('dim', `history: ${state.items.length}/${state.limit}: `) + theme.fg(color, preview), width)];
};

const persistState = (pi: ExtensionAPI, state: HistoryState, cwd?: string) => {
  pi.appendEntry(HISTORY_STATE_TYPE, state);

  if (!cwd) return;
  const filePath = getHistoryDataPath(cwd);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ items: state.items, cursor: state.cursor, limit: state.limit }, null, 2) + '\n', 'utf8');
  } catch (error) {
    // The session entry above remains authoritative in read-only projects.
    if (!['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
};

const updateWidget = (ctx: any, state: HistoryState) => {
  if (!ctx.hasUI) return;
  ctx.ui.setWidget(
    'prompt-history',
    (_tui: any, theme: any) => ({
      render: (width: number) => renderWidget(theme, state, width),
      invalidate: () => {}
    }),
    { placement: 'belowEditor' }
  );
};

const loadCursorIntoEditor = (ctx: any, state: HistoryState) => {
  if (state.cursor === null || !state.items[state.cursor]) {
    ctx.ui.setEditorText('');
    ctx.ui.notify('Cleared history selection.', 'info');
    return;
  }
  const item = state.items[state.cursor]!;
  ctx.ui.setEditorText(item.text);
  ctx.ui.notify(`Loaded saved ${item.role} entry ${state.items.length - state.cursor}/${state.items.length} into the editor.`, 'info');
};

const cycleHistory = (ctx: any, state: HistoryState, direction: 'older' | 'newer') => {
  if (state.items.length === 0) {
    ctx.ui.notify('No conversation history captured yet.', 'warning');
    return;
  }

  if (direction === 'older') {
    state.cursor = state.cursor === null
      ? state.items.length - 1
      : state.cursor === 0
        ? null
        : state.cursor - 1;
  } else {
    state.cursor = state.cursor === null
      ? 0
      : state.cursor >= state.items.length - 1
        ? null
        : state.cursor + 1;
  }

  loadCursorIntoEditor(ctx, state);
};

export default function promptHistoryExtension(pi: ExtensionAPI) {
  const state: HistoryState = { items: [], cursor: null, limit: HISTORY_LIMIT };

  pi.on('session_start', (_event, ctx) => {
    const saved = ctx.sessionManager
      .getEntries()
      .filter((entry: { type: string; customType?: string }) => entry.type === 'custom' && entry.customType === HISTORY_STATE_TYPE)
      .pop() as { data?: HistoryState } | undefined;

    const fileState = loadPersistedState(ctx.cwd);
    state.limit = fileState?.limit ?? (isValidHistoryLimit(saved?.data?.limit) ? saved.data.limit : HISTORY_LIMIT);
    state.items = fileState
      ? fileState.items
      : saved?.data?.items?.length
        ? limitHistory(saved.data.items, state.limit)
        : getHistoryFromEntries(ctx.sessionManager.getEntries(), state.limit);
    state.cursor = null;
    persistState(pi, state, ctx.cwd);
    updateWidget(ctx, state);
  });

  pi.on('input', (event, ctx) => {
    if (event.source === 'extension' || !isRecoverableUserInput(event.text)) return { action: 'continue' as const };
    state.items = appendHistoryItem(state.items, 'user', event.text, Date.now(), state.limit);
    state.cursor = null;
    persistState(pi, state, ctx.cwd);
    updateWidget(ctx, state);
    return { action: 'continue' as const };
  });

  pi.on('message_end', (event, ctx) => {
    if (event.message.role !== 'assistant') return;
    const text = extractText(event.message.content);
    if (!text) return;
    state.items = appendHistoryItem(state.items, 'assistant', text, event.message.timestamp ?? Date.now(), state.limit);
    state.cursor = null;
    persistState(pi, state, ctx.cwd);
    updateWidget(ctx, state);
  });

  pi.registerCommand('history', {
    description: 'Browse saved messages (default 200); /history N sets retention to the latest N. Also prev, next, all, export.',
    handler: async (args, ctx) => {
      const raw = args.trim();
      const arg = raw.toLowerCase();

      if (/^\d+$/.test(raw) && isValidHistoryLimit(Number(raw))) {
        state.limit = Number(raw);
        state.items = limitHistory(state.items, state.limit);
        state.cursor = null;
        persistState(pi, state, ctx.cwd);
        updateWidget(ctx, state);
        ctx.ui.notify(`History limit saved: ${state.limit}. Keeping the latest ${state.items.length} entries; older entries removed from this history store.`, 'info');
        return;
      }

      if (raw && !['prev', 'older', 'next', 'newer', 'all', 'show', 'export'].includes(arg) && !arg.startsWith('export ')) {
        ctx.ui.notify('Usage: /history [positive whole-number limit | prev | next | all | export [path]]', 'warning');
        return;
      }

      if (state.items.length === 0) {
        ctx.ui.notify('No conversation history captured yet.', 'warning');
        return;
      }

      if (arg === 'prev' || arg === 'older') {
        cycleHistory(ctx, state, 'older');
        updateWidget(ctx, state);
        return;
      }

      if (arg === 'next' || arg === 'newer') {
        cycleHistory(ctx, state, 'newer');
        updateWidget(ctx, state);
        return;
      }

      if (arg === 'all' || arg === 'show') {
        ctx.ui.setEditorText(formatTranscript(state.items));
        ctx.ui.notify('Loaded the full conversation history transcript into the editor.', 'info');
        return;
      }

      if (arg === 'export' || arg.startsWith('export ')) {
        const filePath = buildExportPath(ctx.cwd, raw.startsWith('export ') ? raw.slice('export '.length) : undefined);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, formatTranscript(state.items), 'utf8');
        ctx.ui.notify(`Exported conversation history to ${filePath}`, 'info');
        ctx.ui.setEditorText(filePath);
        return;
      }

      const items = [...state.items].reverse();
      const selection = ctx.mode === 'tui'
        ? await (async () => {
            // Layout the list with Pi's editor, not guessed/private cursor rows.
            // A zero-line overlay owns keyboard focus while the widget stays
            // directly above the real editor, in regular and fullscreen modes.
            const widgetKey = 'prompt-history-browser';
            try {
              return await ctx.ui.custom(
                (tui: any, theme: Theme, _keybindings: any, done: (result: HistoryBrowserResult) => void) => {
                  const browser = new HistoryBrowser(theme, items, done, () => Number(tui?.terminal?.rows ?? 40));
                  ctx.ui.setWidget(widgetKey, () => browser, { placement: 'aboveEditor' });
                  return {
                    render: () => [],
                    invalidate: () => browser.invalidate(),
                    handleInput: (data: string) => {
                      browser.handleInput(data);
                      tui.requestRender();
                    }
                  };
                },
                { overlay: true, overlayOptions: { anchor: 'top-left', row: 0, col: 0, width: 1 } }
              );
            } finally {
              ctx.ui.setWidget(widgetKey, undefined);
            }
          })()
        : await (async () => {
            const choices = items.map((item) => `${formatHistoryTimestamp(item.timestamp)} [${formatHistoryRole(item.role)}] ${trimPreview(item.text)}`);
            const selected = await ctx.ui.select('Conversation history', choices);
            const selectedIndex = selected ? choices.findIndex((item) => item === selected) : -1;
            return selectedIndex >= 0 ? { selectedIndex, action: 'copy' as const } : null;
          })();
      if (!selection || selection.selectedIndex < 0) return;

      const selectedItem = items[selection.selectedIndex];
      if (!selectedItem) return;

      state.cursor = state.items.length - 1 - selection.selectedIndex;
      if (selection.action === 'load') {
        loadCursorIntoEditor(ctx, state);
      } else {
        const copied = await copyTextToClipboard(selectedItem.text);
        ctx.ui.notify(
          copied
            ? `Copied saved ${selectedItem.role} history entry to clipboard.`
            : 'Unable to copy history entry: clipboard helpers failed or timed out.',
          copied ? 'info' : 'warning'
        );
      }
      updateWidget(ctx, state);
    }
  });

  pi.registerShortcut('alt+shift+up', {
    description: 'Load an older saved history entry into the editor',
    handler: async (ctx) => {
      cycleHistory(ctx, state, 'older');
      updateWidget(ctx, state);
    }
  });

  pi.registerShortcut('alt+shift+down', {
    description: 'Load a newer saved history entry into the editor',
    handler: async (ctx) => {
      cycleHistory(ctx, state, 'newer');
      updateWidget(ctx, state);
    }
  });
}
