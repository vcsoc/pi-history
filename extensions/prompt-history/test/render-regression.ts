import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { visibleWidth } from '@earendil-works/pi-tui';
import history from '../index.ts';

// Run with Pi's extension loader to test against its bundled TUI implementation.
export default function regression(pi: any) {
  pi.registerCommand('render-regression', { handler: async (_args: string, current: any) => {
    const cwd = mkdtempSync(join(tmpdir(), 'pi-history-render-'));
    const events: any = {}, commands: any = {};
    let widget: any;
    let listWidget: any;
    const theme = current.ui.theme;
    const widths = [0, 1, 2, 10, 20, 40, 93, 112, 160];
    const check = (component: any) => {
      for (const width of widths) for (const line of component.render(width))
        assert.ok(visibleWidth(line) <= width, `${visibleWidth(line)} > ${width}`);
    };
    try {
      history({ on: (name: string, fn: any) => events[name] = fn, appendEntry() {},
        registerCommand: (name: string, command: any) => commands[name] = command, registerShortcut() {} } as any);
      const ctx = { cwd, hasUI: true, mode: 'tui', sessionManager: { getEntries: () => [] },
        ui: { setWidget: (name: string, factory: any) => {
          if (name === 'prompt-history-browser') listWidget = factory?.({}, theme);
          else widget = factory({}, theme);
        }, notify() {},
          custom: async (factory: any) => { check(factory({}, theme, {}, () => {})); check(listWidget); return null; } } };
      events.session_start({}, ctx);
      check(widget);
      for (const text of ['Fixed and installed **v2.4.1**. '.repeat(10), '界🙂e\u0301'.repeat(60), '\x1b[31mcolored text\x1b[0m '.repeat(20)]) {
        events.input({ source: 'interactive', text }, ctx);
        check(widget);
        await commands.history.handler('', ctx);
      }
      // Exercise the real custom UI adapter, not just the browser's render method.
      for (let i = 0; i < 50; i++) events.input({ source: 'interactive', text: `entry-${i}` }, ctx);
      await commands.history.handler('50', ctx);
      for (const keys of [
        { down: '\x1b[B', up: '\x1b[A', escape: '\x1b' },
        { down: '\x1b[1;1B', up: '\x1b[1;1A', escape: '\x1b[27u' },
      ]) {
        let redraws = 0;
        ctx.ui.custom = async (factory: any) => {
          let closed = false;
          const browser = factory({ requestRender: () => redraws++ }, theme, {}, (result: any) => {
            assert.equal(result, null);
            closed = true;
          });
          for (let i = 0; i < 49; i++) browser.handleInput(keys.down);
          assert.match(listWidget.render(93).join('\n'), /Showing 41-50 of 50/);
          for (let i = 0; i < 49; i++) browser.handleInput(keys.up);
          assert.match(listWidget.render(93).join('\n'), /Showing 1-10 of 50/);
          assert.equal(redraws, 98);
          check(browser);
          check(listWidget);
          browser.handleInput(keys.escape);
          assert.equal(closed, true, 'Escape must dismiss history');
          return null;
        };
        await commands.history.handler('', ctx);
      }
      current.ui.notify('PASS: history navigation, Escape, redraw and width regressions', 'info');
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  } });
}
