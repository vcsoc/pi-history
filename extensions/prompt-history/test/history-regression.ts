import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { visibleWidth } from '@earendil-works/pi-tui';
import history from '../index.ts';

// Invoke /history-regression in an isolated Pi RPC session, without inference.
export default function regression(pi: any) {
  pi.registerCommand('history-regression', { handler: async (_args: string, current: any) => {
    const cwd = mkdtempSync(join(tmpdir(), 'pi-history-regression-'));
    const dataPath = join(cwd, '.pi/history/data.json');
    const theme = current.ui.theme;
    const notices: string[] = [];
    let editor = 'untouched draft';
    let checks = 0;
    const verify = (test: () => void) => { test(); checks++; };
    const disk = () => JSON.parse(readFileSync(dataPath, 'utf8'));
    const make = (entries: any[] = []) => {
      const events: any = {}, commands: any = {}, shortcuts: any = {}, widgets = new Map();
      const appends: any[] = [];
      history({ on: (name: string, fn: any) => events[name] = fn,
        appendEntry: (_type: string, data: any) => appends.push(structuredClone(data)),
        registerCommand: (name: string, command: any) => commands[name] = command,
        registerShortcut: (name: string, shortcut: any) => shortcuts[name] = shortcut } as any);
      const tui = { terminal: { rows: 40 }, requestRender() {} };
      const ctx: any = { cwd, hasUI: true, mode: 'tui', sessionManager: { getEntries: () => entries },
        ui: { setWidget: (key: string, factory: any, options: any) => {
          if (!factory) widgets.delete(key);
          else widgets.set(key, { component: factory(tui, theme), placement: options?.placement });
        }, notify: (text: string) => notices.push(text), setEditorText: (text: string) => editor = text } };
      events.session_start({}, ctx);
      return { events, commands, shortcuts, widgets, ctx, tui, appends,
        input: (text: string) => events.input({ source: 'interactive', text }, ctx),
        command: (args: string) => commands.history.handler(args, ctx) };
    };
    try {
      let fixture = make();
      verify(() => assert.equal(disk().limit, 200));
      verify(() => assert.match(fixture.widgets.get('prompt-history').component.render(93).join('\n'), /history: 0\/200/));
      for (let i = 0; i < 205; i++) fixture.input(`entry-${i}`);
      verify(() => assert.equal(disk().items.length, 200));
      verify(() => assert.equal(disk().items[0].text, 'entry-5'));
      fixture.events.input({ source: 'extension', text: 'not captured' }, fixture.ctx);
      fixture.input('/history 50');
      fixture.events.message_end({ message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }] } }, fixture.ctx);
      verify(() => assert.equal(disk().items.length, 200));
      await fixture.command('50');
      verify(() => assert.equal(disk().limit, 50));
      verify(() => assert.deepEqual(disk().items.map((item: any) => item.text), Array.from({ length: 50 }, (_, i) => `entry-${155 + i}`)));
      verify(() => assert.equal(editor, 'untouched draft'));
      fixture = make([{ type: 'message', id: 'old', message: { role: 'user', content: 'must not resurrect', timestamp: 1 } }]);
      verify(() => assert.equal(disk().limit, 50));
      for (let i = 0; i < 55; i++) fixture.input(`new-${i}`);
      verify(() => assert.equal(disk().items[0].text, 'new-5'));
      fixture.events.message_end({ message: { role: 'assistant', timestamp: 42, content: [{ type: 'text', text: 'assistant answer' }, { type: 'thinking', thinking: 'excluded' }] } }, fixture.ctx);
      verify(() => assert.equal(disk().items.at(-1).text, 'assistant answer'));
      verify(() => assert.equal(disk().items.length, 50));
      const beforeInvalid = readFileSync(dataPath, 'utf8');
      for (const invalid of ['0', '-3', '1.5', '50 extra', 'Infinity', '9007199254740992', 'wat']) await fixture.command(invalid);
      verify(() => assert.equal(readFileSync(dataPath, 'utf8'), beforeInvalid));
      await fixture.command('200');
      verify(() => assert.equal(disk().limit, 200));
      verify(() => assert.equal(disk().items.length, 50, 'increasing retention must not resurrect pruned records'));
      const beforeNavigation = readFileSync(dataPath, 'utf8');
      const appendsBeforeNavigation = fixture.appends.length;
      await fixture.command('prev');
      verify(() => assert.equal(editor, 'assistant answer'));
      await fixture.command('next');
      verify(() => assert.equal(editor, ''));
      await fixture.shortcuts['alt+shift+up'].handler(fixture.ctx);
      await fixture.shortcuts['alt+shift+down'].handler(fixture.ctx);
      verify(() => assert.equal(readFileSync(dataPath, 'utf8'), beforeNavigation));
      verify(() => assert.equal(fixture.appends.length, appendsBeforeNavigation, 'navigation must not append session state'));
      await fixture.command('all');
      verify(() => assert.match(editor, /assistant answer/));
      await fixture.command('export transcript.md');
      verify(() => assert.match(readFileSync(join(cwd, 'transcript.md'), 'utf8'), /assistant answer/));
      await fixture.command('1');
      fixture.input('only newest');
      verify(() => assert.deepEqual(disk().items.map((item: any) => item.text), ['only newest']));

      // Legacy files have no limit. Migrate without losing their stored messages.
      writeFileSync(dataPath, JSON.stringify({ items: [{ id: 'legacy', role: 'user', text: 'legacy retained', timestamp: 1 }], cursor: null }));
      fixture = make();
      verify(() => assert.equal(disk().limit, 200));
      verify(() => assert.equal(disk().items[0].text, 'legacy retained'));
      // An explicitly empty file is authoritative, not a trigger to resurrect old session entries.
      writeFileSync(dataPath, JSON.stringify({ items: [], cursor: null, limit: 25 }));
      fixture = make([{ type: 'message', id: 'old', message: { role: 'user', content: 'must not resurrect', timestamp: 1 } }]);
      verify(() => assert.equal(disk().items.length, 0));
      await fixture.command('50');
      verify(() => assert.equal(disk().limit, 50, 'setting a limit works even with empty history'));
      for (let i = 0; i < 55; i++) fixture.input(`browse-${i}`);
      const widths = [0, 1, 2, 10, 20, 40, 93, 112, 160];
      fixture.ctx.ui.custom = async (factory: any, options: any) => {
        assert.equal(options.overlay, true);
        let result: any = undefined;
        const controller = factory(fixture.tui, theme, {}, (value: any) => result = value);
        const widget = fixture.widgets.get('prompt-history-browser');
        verify(() => assert.equal(widget.placement, 'aboveEditor'));
        verify(() => assert.deepEqual(controller.render(93), [], 'focus overlay must not draw a centered list'));
        for (const width of widths) for (const line of widget.component.render(width))
          assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`);
        controller.handleInput('\x1b[F');
        verify(() => assert.match(widget.component.render(93).join('\n'), /Showing 41-50 of 50/));
        fixture.tui.terminal.rows = 18;
        const shortLines = widget.component.render(40);
        verify(() => assert.equal(shortLines.length, 12));
        verify(() => assert.match(shortLines.join('\n'), /Showing 45-50 of 50/));
        controller.handleInput('\x1b[H');
        controller.handleInput('\x1b');
        verify(() => assert.equal(result, null));
        return result;
      };
      await fixture.command('');
      verify(() => assert.equal(fixture.widgets.has('prompt-history-browser'), false, 'dismiss removes the list widget'));
      fixture.ctx.ui.custom = async (factory: any) => {
        factory(fixture.tui, theme, {}, () => {});
        throw Error('simulated UI failure');
      };
      await assert.rejects(fixture.command(''), /simulated UI failure/);
      verify(() => assert.equal(fixture.widgets.has('prompt-history-browser'), false, 'error removes widget too'));
      fixture.ctx.mode = 'rpc';
      fixture.ctx.ui.select = async (_title: string, choices: string[]) => {
        verify(() => assert.equal(choices.length, 50, 'RPC fallback includes all entries'));
        return undefined;
      };
      await fixture.command('');
      // First-use import and session-state fallback also use the configured capacity.
      rmSync(join(cwd, '.pi/history'), { recursive: true });
      fixture = make(Array.from({ length: 205 }, (_, i) => ({ type: 'message', id: `id-${i}`, message: { role: 'user', content: `seed-${i}`, timestamp: i } })));
      verify(() => assert.equal(disk().items.length, 200));
      verify(() => assert.equal(disk().items[0].text, 'seed-5'));
      rmSync(join(cwd, '.pi/history'), { recursive: true });
      fixture = make([{ type: 'custom', customType: 'prompt-history-state', data: { ...fixture.appends.at(-1), limit: 25 } }]);
      verify(() => assert.equal(disk().items.length, 25));
      // The optional project mirror must not break session capture on read-only projects.
      for (const method of ['mkdirSync', 'writeFileSync'] as const) {
        const original = fs[method];
        try {
          for (const code of ['EACCES', 'EPERM', 'EROFS', 'EIO']) {
            (fs as any)[method] = () => { throw Object.assign(new Error(code), { code }); };
            const before = fixture.appends.length;
            if (code === 'EIO') verify(() => assert.throws(() => fixture.input(`permission-${code}`), /EIO/));
            else verify(() => assert.doesNotThrow(() => fixture.input(`permission-${code}`)));
            verify(() => assert.equal(fixture.appends.length, before + 1, 'session state persists before the optional mirror'));
          }
        } finally { (fs as any)[method] = original; }
      }
      current.ui.notify(`PASS: ${checks} history retention, migration, command, positioning, navigation, resize and cleanup checks`, 'info');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  } });
}
