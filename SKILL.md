---
name: codeindex
description: Plan-driven project memory for agents — a phased checklist plan, a navigable versioned code index (MAP → systems → units → symbols with line numbers) and a session handoff protocol (STATE, CHANGELOG) so any agent can continue another agent's work. Use when a user asks to build something new (check for a plan first), at the start of a session ("resume", "what changed", "where is X"), before editing code to locate it, after editing code to update the index, and at the end of a session ("close session", "handoff", "running out of quota"). Also use to set up the index in a new project.
---

# codeindex

codeindex keeps a project on track across sessions and agents with three layers:

| Question | Where |
|---|---|
| **What** to do, in what order | The **plan**: phases (or sprints, milestones) with `- [ ]` task checkboxes |
| **Where** things are in the code | The **index**: MAP → systems → units → file:line |
| **Where we are** and what happened | `STATE.md` (now, in progress, next) and `CHANGELOG.md` (one entry per session) |

The index without a plan tells an agent where code is, not what to do next or what to record. **No plan, no code**: see *Plan first* below.

The index is read **from the root down** instead of exploring files:
`MAP.md` (what the project is, systems, structure) → `systems/<id>.md` (how a system works, which units form it) → `units/<id>.md` (files, types, functions, line, description) → only then the code, at the exact line.

Script: `scripts/codeindex.mjs` in this skill folder (in a project that vendors the skill: `.claude/skills/codeindex/scripts/codeindex.mjs`). Below, `CI` means `node <that path>`.

## Requirements (check first)

- **Node.js ≥ 22** (`node --version`). Missing → install it if you are allowed to (`winget install OpenJS.NodeJS.LTS` · `brew install node` · `apt install nodejs`), otherwise ask the user to install it. Do not continue without it.
- **Universal Ctags** (`ctags --version` must say "Universal Ctags") for non-C# languages. Missing → install it if allowed (`winget install UniversalCtags.Ctags` · `brew install universal-ctags` · `apt install universal-ctags`), otherwise ask. C# uses a built-in parser and works without ctags.
- On Windows, a shell opened before the install may not see the new PATH: open a new shell or refresh PATH.

## Layout (`codeindex/` at the project root)

| File | Written by | Content |
|---|---|---|
| `codeindex.json` | agent | Config: project, **plan** (where the plan lives), **systems**, **units** (glob paths → system), excludes, parsers, visibility |
| `MAP.md` | agent + generated blocks | Overview, systems table, folder tree, "where to look", conventions |
| `INDEX.md` | generated | Lookup: every unit and file with a short description |
| `STATE.md` | agent | Current status, In progress, next steps, open issues (the handoff baton) |
| `CHANGELOG.md` | agent | One entry per session: summary, plan tasks, units touched, commits, notes |
| `systems/<id>.md` | agent + generated `units` block | How a system works, its units, references |
| `units/<id>.md` | generated (+ hand-written Notes block) | Files → types → members: line, signature, description |
| `data/<unit>.json` | generated + agent | Descriptions for symbols that have no doc comment (fill the empty strings) |
| `data/state.json` | generated | Versions and changelogs of generated docs — never edit |

Generated blocks sit between `<!-- codeindex:begin NAME -->` and `<!-- codeindex:end NAME -->`; `scan` rewrites only those.

## Commands

| Command | Use |
|---|---|
| `CI init` | New project: guesses units from top-level folders, creates templates, scans. Then edit `codeindex.json` (real systems/units) and the hand-written docs |
| `CI plan` | Phases with task progress, current phase, next open task, deferred tasks. Exit 1 = no plan (prints how to make one) |
| `CI scan` | After any code change: re-extracts symbols, renders docs, bumps versions |
| `CI scan --check` | Exit 0 up to date · 1 stale · 2 cannot verify (missing tool). For hooks/CI |
| `CI todo [unit]` | Symbols/files without a description |
| `CI find <text>` | Search systems, units, files, symbols → `file:line` |
| `CI changes [--since <rev>]` | STATE's "In progress" note, commits, changed files by unit and new index entries since the last CHANGELOG commit; warns about unlogged work — use when resuming or reviewing |
| `CI install-hook` | Git pre-commit hook that refuses commits while the index is stale |
| `CI version` | Installed codeindex version |

## Plan first

At the start of every session, and whenever the user asks for something to be built — whatever its size, from "a landing page" to "a big game" — run `CI plan`.

- **There is a plan** and the request fits it → work on the next open task (or the one the user names).
- **The request is not in the plan** → say so and ask: add it to the plan (which phase), or replace part of it. Do not code unplanned work silently.
- **There is no plan** → do not write code yet. Ask the user which way they prefer:
  1. **Build the plan together now**: goal, out of scope, phases, tasks with a done criterion each.
  2. **Refine it from their ideas**: they share ideas over time; you keep the draft plan updated and ask what is missing, until they say it is ready.

  Size the plan to the request: a small site may be one phase with five tasks; a large game needs many phases with one document each. If your environment has planning skills (shaping, task breakdown, specs…), use them to make the plan better. Start from `templates/PLAN.md`, then set `plan` in `codeindex.json`. The plan is approved when the user says so — write that on the plan (`**Status:** approved …`).

**Plan format** (simple on purpose): Markdown checkboxes. `- [ ]` open · `- [x]` done · `- [-]` deferred (stays visible, does not block its phase). Checkboxes inside code fences are ignored. Either one file where every heading with checkboxes is a phase (`"plan": { "overview": "PLAN.md", "phases": [] }`), or an overview plus one document per phase (`"phases": ["docs/phases/*.md"]`, natural order; each file is one phase). Each task is small enough for one session and says how to check it is done.

**While working:** tick a task `[x]` only when its done criterion holds (add a short evidence note after it). Changing the plan — new tasks, moved or dropped phases — is the user's call: propose it, then edit.

## Protocol

**Navigate (finding where to work):** read `MAP.md` → the relevant `systems/<id>.md` → `units/<id>.md` → open the file only around the listed line. Or `CI find <name>`. Do not scan the whole codebase when the index can answer.

**Resume (start of session):** `CI plan` (where the project stands; no plan → *Plan first*), read `STATE.md`, then `CHANGELOG.md` entries newer than your last one, then `CI changes` for unlogged work. If it warns that work has no CHANGELOG entry, the previous session never closed (usually out of quota): its "In progress" note and the listed files say where it stopped — continue from there. If `CI scan --check` reports stale, the previous agent forgot to scan: run `CI scan` and mention it.

**Before each task:** write one line under `## In progress` in `STATE.md`: the plan task id, the files you will touch, and the next step (update it when the step changes). It costs nothing and is the only trace left if you run out of quota before closing; it need not be committed.

**After editing code:**
1. Give every new/changed public symbol a one-line doc comment in code (`///`, `/** */`, `#`, docstring). That *is* its description. Only when a comment is impossible, fill `data/<unit>.json`.
2. New folder or module → add/adjust a unit in `codeindex.json` (`paths` globs, `system`, `description`); new system → add it to `systems`.
3. `CI scan`, then `CI todo` must be empty for what you touched.
4. If a system's behaviour or the structure changed, update `systems/<id>.md` / `MAP.md` text and add a line to their Changelog (bump their version once per day).

**Close (end of session, or before running out of quota):**
1. `CI scan` (and `CI scan --check` → 0).
2. Tick the plan tasks finished this session (`[x]` + short evidence).
3. `CHANGELOG.md`: new entry at the top (date, agent+model, summary, plan tasks done or advanced, units, commits, notes for the next agent).
4. `STATE.md`: update Now / Next / Open issues, set In progress back to `_Nothing._`, bump version.
5. Commit everything (code + `codeindex/`).

## Versioning rules

- Generated docs (`units/*.md`, `INDEX.md`): start at 0.1; when symbols, signatures or descriptions change, the minor version bumps and a changelog entry lists `+` added, `-` removed, `~` changed. **At most one version per day**: same-day changes merge into that day's entry. Line-number changes never bump.
- Hand-written docs (`MAP`, `STATE`, `systems/*`): the agent bumps the version and adds a dated changelog line.
- Git remains the source of truth for exact diffs; CHANGELOG entries reference commits.

## Config reference (`codeindex.json`)

```json
{
  "project": "Name", "description": "…",
  "plan": { "overview": "PLAN.md", "phases": ["docs/phases/*.md"] },
  "systems": [{ "id": "npcs", "name": "NPCs", "description": "…", "status": "Planned — optional" }],
  "units": [{ "id": "npcs-core", "name": "optional", "system": "npcs", "description": "…",
              "paths": ["src/npcs/core/**/*.ts"], "exclude": ["**/*.test.ts"] }],
  "excludes": ["extra globs"],
  "parsers": { ".cs": "csharp", ".md": "none" },
  "ctagsKinds": ["class", "function", "method", "…"],
  "visibility": { "includePrivate": false, "alwaysNames": ["Awake"], "alwaysAttributes": ["SerializeField"], "autoDescriptions": { "Test": "Test." } },
  "tree": { "depth": 3, "ignore": ["docs/*"] }
}
```

A unit is any cohesive group of code (folder, module, package, assembly). Keep units small enough that one unit doc is a comfortable read (split above ~40 symbols).

## Limitations

- Symbols come from Universal Ctags (100+ languages) or the built-in C# scanner; neither is a compiler. C#: methods returning tuples are not indexed.
- Descriptions are only as good as the doc comments; `todo` keeps the gaps visible.
- Private members are hidden unless documented, whitelisted (`alwaysNames`/`alwaysAttributes`) or `includePrivate` is set.

## Setting up a new project

0. **Plan first**: `CI plan` exits 1 until a plan exists — agree it with the user (see *Plan first*).
1. Put the skill where agents find it: inside the project (`.claude/skills/codeindex/`, recommended so every agent and clone has it) or in a user skills folder (`~/.claude/skills/`, `~/.codex/skills/`, `~/.agents/skills/`).
2. `CI init` in the project root, then edit `codeindex/codeindex.json`: real systems, units (globs) and descriptions. `CI scan`.
3. Write `MAP.md` (overview, where to look, conventions) and `STATE.md`; set `plan` in `codeindex.json` (`init` picks up an existing `PLAN.md` / `ROADMAP.md`).
4. Paste `templates/AGENTS-section.md` into the project's `AGENTS.md` (create it if missing; add a `CLAUDE.md` containing `@AGENTS.md` for Claude Code).
5. `CI install-hook` to refuse commits with a stale index.
