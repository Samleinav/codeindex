# Changelog

## 0.1.2 — 2026-12-01

- `STATE.md` gets an `## In progress` section; the protocol asks agents to fill it before each task, so a session that runs out of quota still leaves a trace.
- `changes` prints STATE's "In progress" note and warns when commits or uncommitted files have no `CHANGELOG.md` entry (a session that never closed).
- `changes` lists only index changelog lines that are new since the reference commit (before, every same-day entry was listed).

## 0.1.1 — 2026-12-01

- Fix: a line like `[SerializeField] private int _x;` was treated as an attribute line, so the next declaration inherited its doc comment. Only attribute-only lines are skipped now.
- `find`: missing space before the description.

## 0.1.0 — 2026-12-01

- First release: `init`, `scan [--check]`, `todo`, `find`, `changes`, `install-hook`, `version`.
- Symbols from Universal Ctags plus a built-in C# scanner; descriptions from doc comments or `data/<unit>.json`.
- Generated unit docs and INDEX with versions and per-change changelogs (one version per day at most).
- Hand-written MAP / STATE / CHANGELOG / system docs with generated blocks.
