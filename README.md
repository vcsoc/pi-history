# @vcsoc/pi-prompt-history

A pi package that adds a `/history` extension with project-scoped persistence.

## Features

- Tracks the last 50 user/assistant messages
- Persists history per project to `.pi/history/data.json`
- `/history` command to browse, show, and export history
- `alt+shift+up` / `alt+shift+down` shortcuts to cycle history into the editor
- One-line history widget below the editor

## Install

From a local path:

```bash
pi install ./packages/pi-prompt-history
```

Project-local install:

```bash
pi install -l ./packages/pi-prompt-history
```

Or run pi with it for a one-off test:

```bash
pi -e ./packages/pi-prompt-history
```

## Usage

- `/history` - open the history picker
- `/history prev` - load an older entry
- `/history next` - load a newer entry
- `/history show` - load the full transcript into the editor
- `/history export [path]` - export transcript to a file

## Persistence

History is stored in:

```text
.pi/history/data.json
```

This makes history survive restarting pi even if you start a new session in the same project.

## Sharing

You can share this package by:

- committing this folder to a git repo and installing via `pi install <git-url>`
- publishing it to npm and installing via `pi install npm:@vcsoc/pi-prompt-history`
