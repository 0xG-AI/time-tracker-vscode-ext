# VS Code Time Tracker Extension

This extension tracks the time you spend on specific files (windows) and projects (workspaces) in Visual Studio Code.

## Features

- Automatically tracks time spent on the active file (window) and workspace (project).
- Status bar item shows current project total time, with click to start/pause.
- Output channel shows detailed live tracking updates (appended periodically).
- Sidebar view (Time Tracker icon) with active project report + all projects reports section.
- Pauses tracking when VS Code loses focus.
- Tracks time in intervals and on editor changes.
- Data is persisted using VS Code's global state.

## Usage

1. Install the extension in VS Code (load from source or package).
2. It activates automatically on startup.
3. Status bar shows project total time (click to toggle tracking); output channel shows live updates.
4. Sidebar (click Time Tracker icon) shows active project report + all projects section (toolbar for refresh/expand/collapse).
5. Command palette: "Time Tracker: Show Report" (output), "Refresh Report"/expand/collapse/export CSV (sidebar toolbar), or "Show Stats Dashboard" (webview with themed charts: pie/project, bar/files, heatmap/daily, line/timeline). Time data persists across VS Code restarts.

## Configuration

- `timeTracker.trackInterval`: Interval in seconds to update tracking (default: 60).

## Development

- Written in TypeScript; source in `src/extension.ts`, compiled to `out/extension.js`.
- Run `npm run compile` to build.
- To package: Use `vsce package` (requires vsce installed).
- Note: Since internet is disabled, full packaging not possible here.

## How it works

- Uses `onDidChangeActiveTextEditor` to detect file switches.
- Uses `onDidChangeWindowState` to pause on loss of focus.
- Stores time data per workspace path and file URI.
- Reports in minutes.

