# Prompt History

`/history` opens a newest-first list **above the input editor**. The list follows the editor layout instead of floating at the center of the terminal.

- Default retention: **200 user/assistant messages combined**.
- `/history 50`: save a per-project limit of 50 and immediately retain only the latest 50 entries. It does not open the list or overwrite your editor draft.
- `/history 200`: increase the capacity again. Previously removed entries are not restored.
- Limits must be positive whole numbers.

The limit and entries persist in `.pi/history/data.json` and session custom state, across reloads/restarts. Existing files without a limit migrate to 200, preserving available entries. Older entries already discarded under the old limit cannot be recovered automatically. Lowering the limit trims this extension's store, not the original Pi session transcript.

## Browsing

- Up/Down: select; Page Up/Page Down: jump; Home/End: newest/oldest.
- Enter: copy selected entry to clipboard.
- Shift+Enter: load selected entry into the editor.
- Escape/Ctrl+C: close without replacing the editor draft.
- `/history prev` / `/history next`, or Alt+Shift+Up/Down: cycle entries into the editor.
- `/history all`: load the retained transcript into the editor.
- `/history export [path]`: export retained entries to Markdown.

Only public text is captured, not hidden thinking. Slash commands and extension-injected input are excluded. History files contain conversation text; keep them private.

## Releases

The standalone package is versioned in the repository-root `package.json` and
`CHANGELOG.md`. Its current release is `0.2.0`; the former configuration repository's
internal `1.0.1` documentation label is not the standalone package version.

## Tests

Run `npm test` from the repository root for isolated Pi RPC retention, permission,
navigation, and Unicode/ANSI width checks. `npm run test:tui` exercises the real
terminal layout without inference; `HISTORY_TEST_EXTENSION_ROOT` can target an
installed copy. No sibling extension repositories are required.
