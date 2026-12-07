"""Real Pi PTY placement/navigation/retention tests; isolated history and dead provider."""
import codecs, fcntl, json, os, pty, re, select, shutil, signal, socket, struct, tempfile, termios, time, unicodedata
from pathlib import Path

root = Path(os.environ.get('HISTORY_TEST_EXTENSION_ROOT', Path(__file__).resolve().parent.parent))

class Screen:
    """Small ANSI screen reader for the cursor/erase sequences emitted by Pi."""
    def __init__(self, rows, cols):
        self.rows, self.cols = rows, cols
        self.cells = [[' '] * cols for _ in range(rows)]
        self.row = self.col = 0
        self.pending = ''
        self.decoder = codecs.getincrementaldecoder('utf8')('replace')
    def resize(self, rows, cols):
        self.cells = [(line[:cols] + [' '] * cols)[:cols] for line in self.cells[:rows]]
        self.cells += [[' '] * cols for _ in range(rows - len(self.cells))]
        self.rows, self.cols = rows, cols
        self.row, self.col = min(self.row, rows - 1), min(self.col, cols - 1)
    def newline(self):
        self.row += 1
        if self.row >= self.rows:
            self.cells.pop(0); self.cells.append([' '] * self.cols); self.row = self.rows - 1
    def feed(self, data):
        self.pending += self.decoder.decode(data)
        while self.pending:
            if self.pending.startswith('\x1b['):
                match = re.match(r'\x1b\[([0-?]*)([ -/]*)([@-~])', self.pending)
                if not match: break
                params, _, action = match.groups()
                self.pending = self.pending[match.end():]
                numbers = [int(x) if x.isdigit() else 0 for x in params.lstrip('?').split(';')]
                n = numbers[0] or 1
                if action in 'Hf': self.row, self.col = n - 1, (numbers[1] or 1) - 1 if len(numbers) > 1 else 0
                elif action == 'A': self.row -= n
                elif action == 'B': self.row += n
                elif action == 'C': self.col += n
                elif action == 'D': self.col -= n
                elif action == 'G': self.col = n - 1
                elif action == 'd': self.row = n - 1
                elif action == 'K':
                    a, b = (0, self.cols) if numbers[0] == 2 else (0, self.col + 1) if numbers[0] == 1 else (self.col, self.cols)
                    self.cells[self.row][a:b] = [' '] * (b - a)
                elif action == 'J':
                    if numbers[0] in [2, 3]: self.cells = [[' '] * self.cols for _ in range(self.rows)]
                    elif numbers[0] == 0:
                        self.cells[self.row][self.col:] = [' '] * (self.cols - self.col)
                        for i in range(self.row + 1, self.rows): self.cells[i] = [' '] * self.cols
                self.row, self.col = max(0, min(self.rows - 1, self.row)), max(0, min(self.cols - 1, self.col))
            elif self.pending.startswith('\x1b]') or self.pending.startswith('\x1bP'):
                match = re.search(r'\x07|\x1b\\', self.pending)
                if not match: break
                self.pending = self.pending[match.end():]
            elif self.pending[0] == '\x1b':
                if len(self.pending) < 2: break
                self.pending = self.pending[2:]
            else:
                char, self.pending = self.pending[0], self.pending[1:]
                if char == '\r': self.col = 0
                elif char == '\n': self.newline()
                elif char == '\b': self.col = max(0, self.col - 1)
                elif ord(char) >= 32:
                    size = 0 if unicodedata.combining(char) else 2 if unicodedata.east_asian_width(char) in 'WF' else 1
                    if not size: continue
                    if self.col >= self.cols: self.col = 0; self.newline()
                    self.cells[self.row][self.col] = char
                    if size == 2 and self.col + 1 < self.cols: self.cells[self.row][self.col + 1] = ''
                    self.col += size
    def lines(self): return [''.join(line) for line in self.cells]

def run(mode):
    home = Path(tempfile.mkdtemp(prefix='history-pty-')); agent = home / 'agent'; agent.mkdir()
    (agent / 'models.json').write_text(json.dumps({'providers': {'fixture': {'baseUrl': 'http://127.0.0.1:9/v1', 'api': 'openai-completions', 'apiKey': 'fixture-unused', 'models': [{'id': 'one', 'reasoning': False}]}}}))
    (agent / 'settings.json').write_text(json.dumps({'defaultProvider': 'fixture', 'defaultModel': 'one', 'defaultThinkingLevel': 'off'}))
    store = home / '.pi/history/data.json'; store.parent.mkdir(parents=True)
    store.write_text(json.dumps({'items': [{'id': str(i), 'role': 'user', 'text': 'entry-' + str(i), 'timestamp': 1700000000000 + i} for i in range(205)], 'cursor': None}))
    fixture = home / 'fixture.ts'
    fixture.write_text('import history from ' + json.dumps(str(root / 'index.ts')) + ';\nexport default function(pi) { let command; history({...pi, registerCommand(name, options) { if(name === "history") command = options; pi.registerCommand(name, options); }}); pi.registerCommand("history-fixture-open", {handler: async (_args, ctx) => { ctx.ui.setEditorText("DRAFT_SENTINEL"); await command.handler("", ctx); }}); }\n')
    env = dict(os.environ, TERM='xterm-256color', PI_CODING_AGENT_DIR=str(agent), PI_SKIP_VERSION_CHECK='1', PI_OFFLINE='1')
    # A stalled clipboard helper must not prevent the picker from closing or redraws.
    bin_dir = home / 'bin'; bin_dir.mkdir()
    for helper in ['pbcopy', 'wl-copy', 'xclip', 'xsel']:
        file = bin_dir / helper
        file.write_text('#!/bin/sh\nexec /usr/bin/sleep 20\n')
        file.chmod(0o700)
    env['PATH'] = str(bin_dir) + os.pathsep + env['PATH']
    pid, master = pty.fork()
    if pid == 0:
        os.chdir(home)
        os.execvpe('pi', ['pi', '--tui-mode', mode, '--no-session', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '-e', str(fixture)], env)
    screen = Screen(36, 120)
    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', 36, 120, 0, 0))
    transcript = bytearray()
    def pump(seconds=0.7):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if select.select([master], [], [], 0.1)[0]:
                try: data = os.read(master, 65536)
                except OSError: break
                transcript.extend(data); screen.feed(data)
                if b'\x1b[6n' in data: os.write(master, b'\x1b[1;1R')
    def send(keys, seconds=0.7): os.write(master, keys); pump(seconds)
    def save():
        Path('/tmp/history-' + mode + '-screen.txt').write_text('\n'.join(screen.lines()))
        Path('/tmp/history-' + mode + '-terminal.log').write_bytes(transcript)
    def placement():
        lines = screen.lines(); save()
        title = next((i for i, line in enumerate(lines) if 'Conversation history' in line), -1)
        draft = next((i for i, line in enumerate(lines) if 'DRAFT_SENTINEL' in line), -1)
        bottom = next((i for i in range(max(0, title), len(lines)) if '╰' in lines[i] and '╯' in lines[i]), -1)
        assert title >= 0 and bottom > title and draft > bottom, '\n'.join(lines)
        assert draft - bottom <= 3, 'History is not directly above editor: ' + '\n'.join(lines)
    try:
        pump(2)
        assert json.loads(store.read_text())['limit'] == 200
        assert len(json.loads(store.read_text())['items']) == 200
        send(b'/history-fixture-open\r')
        placement()
        assert 'Showing 1-10 of 200' in '\n'.join(screen.lines())
        send(b'\x1b[F')
        assert 'Showing 191-200 of 200' in '\n'.join(screen.lines())
        # Resize while focused: the list must remain attached to the editor.
        screen.resize(24, 80)
        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0)); os.kill(pid, signal.SIGWINCH); pump()
        placement()
        send(b'\x1b')
        assert 'Conversation history' not in '\n'.join(screen.lines())
        assert 'DRAFT_SENTINEL' in '\n'.join(screen.lines())
        # Clear the retained draft before entering a real slash command.
        send(b'\x15/history 50\r')
        data = json.loads(store.read_text())
        assert data['limit'] == 50 and len(data['items']) == 50
        assert data['items'][0]['text'] == 'entry-155' and data['items'][-1]['text'] == 'entry-204'
        send(b'/history\r')
        assert 'Showing 1-10 of 50' in '\n'.join(screen.lines())
        send(b'\x1b[B\x1b[13;2u')
        assert 'entry-203' in '\n'.join(screen.lines()) and 'Conversation history' not in '\n'.join(screen.lines()), 'Shift+Enter must load selected entry'
        send(b'\x15/history\r')
        assert 'Conversation history' in '\n'.join(screen.lines())
        before = store.read_bytes()
        send(b'\r', 0.5)
        assert 'Conversation history' not in '\n'.join(screen.lines()), 'Clipboard must not block picker dismissal'
        pump(5)
        assert 'clipboard helpers failed or timed out' in '\n'.join(screen.lines())
        assert store.read_bytes() == before, 'Browsing must not rewrite history'
        send(b'/history\r')
        assert 'Conversation history' in '\n'.join(screen.lines()), 'Picker must reopen after clipboard timeout'
        send(b'\x1b')
        assert not (agent / 'sessions').exists(), 'No model/session generation expected'
        print('PASS: real Pi ' + mode + ' history above editor, resize, End/Escape, draft preservation, /history 50 Shift+Enter load, and stalled clipboard recovery')
    finally:
        save()
        try: os.kill(pid, signal.SIGTERM)
        except ProcessLookupError: pass
        time.sleep(0.2)
        try:
            waited, _ = os.waitpid(pid, os.WNOHANG)
            if not waited: os.kill(pid, signal.SIGKILL); os.waitpid(pid, 0)
        except (ProcessLookupError, ChildProcessError): pass
        os.close(master); shutil.rmtree(home)

for mode in ['fullscreen', 'regular']: run(mode)
