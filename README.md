# Pi History

Project-scoped conversation history for Pi, available through `/history`.

## Install

```sh
pi install https://github.com/vcsoc/pi-history.git
```

Restart Pi or run `/reload` after installation. If you previously copied
`prompt-history` into `~/.pi/agent/extensions/`, move that manual copy outside
`extensions/` before reloading, so capture handlers and `/history` are not loaded
twice. Preserve your `.pi/history/data.json`; it does not need to be moved or reset.

To pin the current semantic release instead of following the default branch:

```sh
pi install git:github.com/vcsoc/pi-history@v0.2.0
```

Pi supplies the coding-agent and TUI peer dependencies. Clipboard copying uses
`pbcopy` on macOS, `clip.exe` on Windows, or `wl-copy`, `xclip`, then `xsel` on Linux.
Each helper has a 1.5-second timeout and failures do not block the UI indefinitely.

## Usage

- `/history`: newest-first keyboard browser directly above the input editor.
- `/history 50`: persist a project limit of 50 and retain only the latest 50 entries.
- `/history 200`: restore the default capacity for future capture; pruned entries do not return.
- `/history prev` / `/history next`: load older/newer entries into the editor.
- `/history all` (or `show`): load the retained transcript into the editor.
- `/history export [path]`: export retained entries as Markdown.

Up/Down, Page Up/Page Down and Home/End navigate the list. Enter copies the
selection; Shift+Enter loads it into the editor. Escape/Ctrl+C dismisses the list
without replacing your draft. Alt+Shift+Up/Down cycles entries without opening it.
The one-line history summary remains below the editor.

## Persistence And Privacy

The default capacity is **200 combined user and assistant messages**. A positive
whole-number limit applies per project and persists with the messages in
`.pi/history/data.json` and Pi session custom state. Existing files without a limit
migrate to 200 while retaining available messages. An empty history file is
authoritative; it does not cause old session messages to be imported again.

Only public text is captured, not hidden thinking. Slash commands and
extension-injected input are excluded. Navigating the list does not rewrite the
history store. Read-only project permission errors affect only the optional disk
mirror; session state is still appended. Other I/O errors are not suppressed.
Lowering the limit trims this extension's store, not Pi's original session transcript.

History files and exports contain conversation text: keep them private. This
repository contains code/tests only, not user histories, credentials or settings.

## Development And Releases

Requires `pi` and Node.js on PATH; the terminal test additionally needs Python 3
and POSIX PTY support. Tests use isolated project/agent directories and a dead
provider endpoint; they do not invoke a model or use your live history. Clipboard
helpers are mocked during the terminal test, including macOS `pbcopy`.

```sh
npm test
npm run test:tui
```

The RPC suite runs retention, migration, command, permission-error and navigation
checks against Pi's actual loader, plus ANSI/Unicode width regressions. The PTY
suite checks regular/fullscreen positioning, resize, draft preservation, copy
helper timeouts, and Shift+Enter load. It writes synthetic diagnostics under
`/tmp/history-*`.

Semantic versioning is maintained in `package.json`, `CHANGELOG.md`, and matching
`v<version>` Git tags. Patches are compatible fixes, minors add compatible
functionality, and majors introduce breaking changes. Version `0.2.0` upgrades the
original `0.1.0` package to the current MyPi history implementation, retaining the
existing Git history and on-disk data format.
