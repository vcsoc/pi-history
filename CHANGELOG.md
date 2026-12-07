# Changelog

## [0.2.0] - 2026-12-07

### Added
- Keyboard-navigable newest-first history browser above the editor in regular and fullscreen Pi.
- Configurable persisted retention with `/history N`; default capacity is now 200 combined messages.
- Copy with Enter, load with Shift+Enter, and dismiss without replacing the editor draft.
- Standalone RPC and PTY regression tests, including read-only persistence and clipboard timeout coverage.

### Fixed
- Copy asynchronously with a 1.5-second timeout per helper instead of blocking Pi.
- Bound preview processing for large saved messages.
- Avoid rewriting history while browsing or cycling selections.
- Keep session history usable when the optional project mirror is read-only.
- Declare both host peer dependencies and explicitly select the production entry point.

### Changed
- Package name is now `@vcsoc/pi-history`, matching `https://github.com/vcsoc/pi-history.git`.
- Preserve the existing on-disk history format and migrate files without retention metadata.

## [0.1.0]

- Original project-scoped persistent history package with browsing, cycling and export.
