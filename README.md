# codeindex

**A navigable, versioned code index for AI coding agents — and the humans who review them.**

Agents usually understand a codebase by exploring it leaf by leaf: open a file, then another, then another. codeindex lets them start at the root instead:

```
MAP.md            what the project is, its systems, its folder tree
 └ systems/npcs.md       how the NPC system works, which units form it
    └ units/npcs-core.md     every file → type → function, with line number and one-line description
       └ the code, opened only at the line that matters
```

It also gives multi-agent work a paper trail: every session leaves a `CHANGELOG.md` entry and an updated `STATE.md`, generated docs carry versions and per-change changelogs, and a git hook refuses commits while the index is stale. When one agent runs out of quota, another (Claude Code, Codex, Antigravity, Cursor…) picks up from `STATE.md` and `codeindex changes` without re-reading the project.

## Plan first

codeindex works on top of a **plan**. The index says *where* code is; only a plan says *what* to do next and *what* to record:

| Question | Where |
|---|---|
| What to do, in what order | The plan: phases (or sprints, milestones) with Markdown task checkboxes |
| Where things are in the code | The index: MAP → systems → units → file:line |
| Where we are, what happened | `STATE.md` and `CHANGELOG.md` |

The plan format is deliberately plain: `- [ ]` open, `- [x]` done, `- [-]` deferred — in one `PLAN.md` (each heading with checkboxes is a phase) or in one document per phase. `codeindex plan` reads it and prints progress, the current phase and the next task.

When there is no plan — whether the user asks for "a landing page" or "a big open-world game" — the agent does not start coding. It asks the user whether to build the plan together now, or to refine it from their ideas until they say it is ready, sized to the request and helped by any planning skills the agent has. A request outside the plan is placed in the plan first. Start from [`templates/PLAN.md`](templates/PLAN.md).

## Features

- **Plan-driven.** Work is tracked against phases and task checkboxes; `plan` shows where the project stands and what comes next.
- **Any language.** Symbols come from [Universal Ctags](https://ctags.io) (100+ languages) plus a built-in C# scanner (ctags misses C# generic methods).
- **Descriptions from your doc comments** (`///`, `/** */`, `#`, docstrings). Gaps are listed by `todo` and can be filled in a JSON file when a comment is not possible.
- **Hand-written where it matters, generated where it rots.** `MAP.md`, `STATE.md`, `CHANGELOG.md` and system docs are written by agents; file/symbol tables, line numbers and the folder tree are generated. Generated blocks never overwrite hand-written text.
- **Versions and changelogs.** Unit docs and the index bump their version when symbols, signatures or descriptions change (at most once a day) and list `+` added, `-` removed, `~` changed. Line moves never bump.
- **Session protocol** for resuming and handing off work, written once in `AGENTS.md` so every agent follows it.
- **Zero npm dependencies.** One Node script.

## Requirements

- Node.js ≥ 22 — `winget install OpenJS.NodeJS.LTS` · `brew install node` · `apt install nodejs`
- Universal Ctags (for non-C# code) — `winget install UniversalCtags.Ctags` · `brew install universal-ctags` · `apt install universal-ctags`

## Install

As an [Agent Skill](https://agentskills.io), copy or clone this repository as a `codeindex` folder into a skills directory:

| Where | Path |
|---|---|
| Inside a project (recommended: every agent and every clone gets it) | `<project>/.claude/skills/codeindex/` |
| Claude Code, for all your projects | `~/.claude/skills/codeindex/` |
| Codex | `~/.codex/skills/codeindex/` |
| Other agents | `~/.agents/skills/codeindex/` |

```bash
git clone https://github.com/<owner>/codeindex .claude/skills/codeindex
rm -rf .claude/skills/codeindex/.git   # vendor it into your project
```

Agents without skill support follow the section you paste into `AGENTS.md` (step 4 below).

## Quick start

```bash
CI="node .claude/skills/codeindex/scripts/codeindex.mjs"
$CI init           # creates codeindex/ with a guessed config and templates, then scans
$CI plan           # no plan yet? agree one with the user (templates/PLAN.md), set "plan" in codeindex.json
# edit codeindex/codeindex.json: real systems and units (glob paths), descriptions
$CI scan
$CI todo           # symbols and files without a description
$CI find player    # → src/player/Controller.ts:42 …
$CI install-hook   # refuse commits while the index is stale
```

Then write `codeindex/MAP.md` and `codeindex/STATE.md`, and paste [`templates/AGENTS-section.md`](templates/AGENTS-section.md) into your `AGENTS.md` (for Claude Code, add a `CLAUDE.md` containing `@AGENTS.md`).

## Layout

| File | Written by | Content |
|---|---|---|
| `codeindex/codeindex.json` | agent | Plan location, systems, units (globs → system), excludes, parsers, visibility rules |
| `MAP.md` | agent + generated blocks | Overview, systems table, folder tree, where to look, conventions |
| `INDEX.md` | generated | Every unit and file with a short description |
| `STATE.md` | agent | Current status, what is in progress right now, next steps, open issues |
| `CHANGELOG.md` | agent | One entry per work session |
| `systems/<id>.md` | agent + generated block | How a system works, its units |
| `units/<id>.md` | generated + Notes block | Files → types → members: line, signature, description |
| `data/<unit>.json` | generated + agent | Descriptions for symbols without a doc comment |
| `data/state.json` | generated | Versions and changelogs — do not edit |

Example of a unit doc:

```markdown
### [src/Core/Events/EventBus.cs](../../src/Core/Events/EventBus.cs)

#### `EventBus` · class · L11

| L | Symbol | Description |
|---|---|---|
| 16 | `IDisposable Subscribe<T>(Action<T> handler)` | Subscribes a handler to events of type T. Dispose the returned object to unsubscribe. |
| 27 | `void Publish<T>(T evt)` | Delivers the event to every subscriber of its type, in subscription order. |

## Changelog

### 0.2 — 2026-12-02

- ~ `EventBus.Clear`: `void Clear()` → `void Clear(bool force)`
- + `INew.Go`: `void Go()`
```

## Commands

| Command | Purpose |
|---|---|
| `init` | Create `codeindex/` (config guess + templates) and scan |
| `plan` | Phases and task checkboxes: progress, current phase, next task, deferred; exit 1 when there is no plan |
| `scan` | Refresh symbols, render docs, bump versions |
| `scan --check` | Exit 0 up to date · 1 stale · 2 cannot verify (missing tool) |
| `todo [unit]` | List symbols/files without a description |
| `find <text>` | Search systems, units, files and symbols → `file:line` |
| `changes [--since <rev>]` | Since the last `CHANGELOG.md` commit: STATE's "In progress" note, commits, changed files by unit, new index entries; warns when that work has no CHANGELOG entry (a session that never closed) |
| `install-hook` | Install the git pre-commit hook |
| `version` | Print the version |

All commands accept `--root <dir>`; otherwise the project is found by walking up to the folder that contains `codeindex/codeindex.json`.

## Limitations

- Not a compiler: symbols come from ctags or a lightweight C# scanner. In C#, methods that return tuples are not indexed.
- Descriptions are only as good as the doc comments.
- Private members are hidden unless documented or whitelisted in `visibility`.

## Development

```bash
node --test tests/
```

## Credits

Some ideas (state file as source of truth, rendering docs from it, incremental updates driven by git) were inspired by [Asixa/codemap-skill](https://github.com/Asixa/codemap-skill) (MIT), which focuses on module-level health audits rather than navigation.

## License

[MIT](LICENSE)
