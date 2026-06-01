import fs from 'node:fs';
import path from 'node:path';
import type { ExtensionAPI, SessionEntry } from '@earendil-works/pi-coding-agent';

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
}

const HISTORY_LIMIT = 50;
const HISTORY_STATE_TYPE = 'prompt-history-state';
const HISTORY_FILE_PATH = ['.pi', 'history', 'data.json'];

const trimPreview = (value: string, max = 72) => {
  const compact = value.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max - 1).trimEnd()}…` : compact;
};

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

const limitHistory = (items: HistoryItem[]) => items.slice(-HISTORY_LIMIT);

const appendHistoryItem = (items: HistoryItem[], role: HistoryRole, text: string, timestamp = Date.now()) => {
  const normalized = text.trim();
  if (!normalized) return limitHistory(items);
  return limitHistory([
    ...items,
    {
      id: `history-${role}-${timestamp}-${Math.random().toString(36).slice(2, 8)}`,
      role,
      text: normalized,
      timestamp
    }
  ]);
};

const getHistoryFromEntries = (entries: SessionEntry[]) => {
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
  return limitHistory(items);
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

const getHistoryDataPath = (cwd: string) => path.resolve(cwd, ...HISTORY_FILE_PATH);

const loadPersistedState = (cwd: string): HistoryState | null => {
  const filePath = getHistoryDataPath(cwd);
  if (!fs.existsSync(filePath)) return null;

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<HistoryState>;
    const items = Array.isArray(parsed.items)
      ? parsed.items
          .filter((item): item is HistoryItem => !!item && typeof item === 'object' && (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string' && typeof item.timestamp === 'number' && typeof item.id === 'string')
          .slice(-HISTORY_LIMIT)
      : [];
    const cursor = typeof parsed.cursor === 'number' && parsed.cursor >= 0 && parsed.cursor < items.length ? parsed.cursor : null;
    return { items, cursor };
  } catch {
    return null;
  }
};

const isRecoverableUserInput = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0 && !trimmed.startsWith('/');
};

const renderWidget = (theme: any, state: HistoryState) => {
  if (state.items.length === 0) return [theme.fg('dim', 'history: 0/50')];
  const item = state.cursor === null ? state.items[state.items.length - 1] : state.items[state.cursor];
  const preview = trimPreview(item?.text ?? '', 96);
  const color = item?.role === 'user' ? 'userMessageText' : 'text';
  return [theme.fg('dim', `history: ${state.items.length}/${HISTORY_LIMIT}: `) + theme.fg(color, preview)];
};

const persistState = (pi: ExtensionAPI, state: HistoryState, cwd?: string) => {
  pi.appendEntry(HISTORY_STATE_TYPE, state);

  if (!cwd) return;
  const filePath = getHistoryDataPath(cwd);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ items: state.items, cursor: state.cursor }, null, 2) + '\n', 'utf8');
};

const updateWidget = (ctx: any, state: HistoryState) => {
  if (!ctx.hasUI) return;
  ctx.ui.setWidget(
    'prompt-history',
    (_tui: any, theme: any) => ({
      render: (_width: number) => renderWidget(theme, state),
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
  const state: HistoryState = { items: [], cursor: null };

  pi.on('session_start', (_event, ctx) => {
    const saved = ctx.sessionManager
      .getEntries()
      .filter((entry: { type: string; customType?: string }) => entry.type === 'custom' && entry.customType === HISTORY_STATE_TYPE)
      .pop() as { data?: HistoryState } | undefined;

    const fileState = loadPersistedState(ctx.cwd);
    state.items = fileState?.items?.length
      ? fileState.items.slice(-HISTORY_LIMIT)
      : saved?.data?.items?.length
        ? saved.data.items.slice(-HISTORY_LIMIT)
        : getHistoryFromEntries(ctx.sessionManager.getEntries());
    state.cursor = null;
    persistState(pi, state, ctx.cwd);
    updateWidget(ctx, state);
  });

  pi.on('input', (event, ctx) => {
    if (event.source === 'extension' || !isRecoverableUserInput(event.text)) return { action: 'continue' as const };
    state.items = appendHistoryItem(state.items, 'user', event.text);
    state.cursor = null;
    persistState(pi, state, ctx.cwd);
    updateWidget(ctx, state);
    return { action: 'continue' as const };
  });

  pi.on('message_end', (event, ctx) => {
    if (event.message.role !== 'assistant') return;
    const text = extractText(event.message.content);
    if (!text) return;
    state.items = appendHistoryItem(state.items, 'assistant', text, event.message.timestamp ?? Date.now());
    state.cursor = null;
    persistState(pi, state, ctx.cwd);
    updateWidget(ctx, state);
  });

  pi.registerCommand('history', {
    description: 'Browse, cycle, show, or export the last 50 user/assistant messages.',
    handler: async (args, ctx) => {
      const raw = args.trim();
      const arg = raw.toLowerCase();

      if (state.items.length === 0) {
        ctx.ui.notify('No conversation history captured yet.', 'warning');
        return;
      }

      if (arg === 'prev' || arg === 'older') {
        cycleHistory(ctx, state, 'older');
        persistState(pi, state, ctx.cwd);
        updateWidget(ctx, state);
        return;
      }

      if (arg === 'next' || arg === 'newer') {
        cycleHistory(ctx, state, 'newer');
        persistState(pi, state, ctx.cwd);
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

      const items = [...state.items].reverse().map((item, index) => `${index + 1}. [${item.role}] ${trimPreview(item.text)} — ${new Date(item.timestamp).toLocaleString()}`);
      const selected = await ctx.ui.select('Conversation history', items);
      if (!selected) return;
      const selectedIndex = items.findIndex((item) => item === selected);
      if (selectedIndex < 0) return;

      state.cursor = state.items.length - 1 - selectedIndex;
      loadCursorIntoEditor(ctx, state);
      persistState(pi, state, ctx.cwd);
      updateWidget(ctx, state);
    }
  });

  pi.registerShortcut('alt+shift+up', {
    description: 'Load an older saved history entry into the editor',
    handler: async (ctx) => {
      cycleHistory(ctx, state, 'older');
      persistState(pi, state, ctx.cwd);
      updateWidget(ctx, state);
    }
  });

  pi.registerShortcut('alt+shift+down', {
    description: 'Load a newer saved history entry into the editor',
    handler: async (ctx) => {
      cycleHistory(ctx, state, 'newer');
      persistState(pi, state, ctx.cwd);
      updateWidget(ctx, state);
    }
  });
}
