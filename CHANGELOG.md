# Changelog

All notable changes to this project are documented in this file. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-12-17

### Added
- Desktop uses a native Electron webview through DSH's browser-guest bridge;
  the page is rendered directly, not as screenshots, and the user can click,
  scroll and type in it without a takeover toggle.
- The agent controls a page the **user** navigated to: the webview mounts
  whenever the panel is on screen, and `active` follows the page the panel
  reports rather than whether the agent called `open`.
- `status` reports whether a page is showing and who navigated to it.
- `engines.dsh` requirement, MIT `LICENSE`, CI workflow, `TODO.md`,
  `native-bridge.test.js`.

### Fixed
- A slow page is no longer reported as an `open` timeout: the command waits for
  `did-finish-load` / `did-fail-load` instead of racing a 2.5 s timer, and a
  result that arrives after a timeout still updates the page state.
- `open` and `snapshot` always target the same webview. The view used to be
  rebuilt whenever `active` flipped, so a command could navigate one instance
  while a read hit a fresh blank one.
- The Client module registers again after the package rename; its loader id had
  been left on the old name, which removed the sidebar entry.

### Changed
- Package renamed to `@xiangyaoan/dsh-browser-pilot`; the plugin id and tab id
  follow the new name.
- The session-header button and the plugin icon use the globe DSH's own
  sidebar browser uses.
- `/input` returns 409 in native mode instead of a no-op passthrough.

[Unreleased]: https://github.com/xiangyaoan/dsh-browser-pilot/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/xiangyaoan/dsh-browser-pilot/compare/v1.0.0...v1.1.0
