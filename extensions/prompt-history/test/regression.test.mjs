import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = dirname(fileURLToPath(import.meta.url));
test('history retention and rendering regressions through the actual Pi loader, no inference', { timeout: 30000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'history-rpc-'));
  const agent = join(home, 'agent');
  mkdirSync(agent);
  writeFileSync(join(agent, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:9/v1', api: 'openai-completions', apiKey: 'fixture-unused',
    models: [{ id: 'one', reasoning: false }]
  } } }));
  const child = spawn('pi', ['--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--provider', 'fixture', '--model', 'one', '-e', join(root, 'history-regression.ts'), '-e', join(root, 'render-regression.ts')], {
    cwd: home, env: { ...process.env, PI_CODING_AGENT_DIR: agent, PI_SKIP_VERSION_CHECK: '1', PI_OFFLINE: '1' }, stdio: ['pipe', 'pipe', 'pipe']
  });
  const events = []; let buffer = '', stderr = '';
  child.stderr.on('data', data => stderr += data);
  child.stdout.on('data', data => {
    buffer += data;
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      try { events.push(JSON.parse(buffer.slice(0, i))); } catch {}
      buffer = buffer.slice(i + 1);
    }
  });
  const wait = async (predicate) => {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const value = predicate(); if (value) return value;
      if (child.exitCode !== null) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error(`Timeout/exit: ${stderr}\n${JSON.stringify(events)}`);
  };
  try {
    child.stdin.write(JSON.stringify({ id: 'commands', type: 'get_commands' }) + '\n');
    const commands = await wait(() => events.find(event => event.id === 'commands'));
    for (const name of ['history-regression', 'render-regression']) {
      assert.ok(commands.data.commands.some(command => command.name === name), stderr);
      child.stdin.write(JSON.stringify({ id: name, type: 'prompt', message: '/' + name }) + '\n');
      const response = await wait(() => events.find(event => event.type === 'response' && event.id === name));
      assert.equal(response.success, true, JSON.stringify(events));
    }
    const notices = events.filter(event => event.type === 'extension_ui_request' && event.method === 'notify');
    assert.ok(notices.some(event => /^PASS: \d+ history retention/.test(event.message)), JSON.stringify(events));
    assert.ok(notices.some(event => event.message.includes('PASS: history navigation')), JSON.stringify(events));
    assert.equal(events.some(event => event.type === 'agent_start'), false, 'no provider turn');
    console.log(notices.map(event => event.message).join('\n'));
  } finally {
    child.stdin.end();
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 1500))]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await new Promise(resolve => child.once('exit', resolve));
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
});
