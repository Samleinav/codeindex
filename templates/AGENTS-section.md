## codeindex (mandatory)

This project keeps a code index in `codeindex/`. Read it from the root down instead of exploring files:
`codeindex/STATE.md` (status, next steps) → `codeindex/MAP.md` (overview, systems, structure) → `codeindex/systems/<id>.md` → `codeindex/units/<id>.md` (functions with line numbers) → the code at that line. Flat lookup: `codeindex/INDEX.md`. Search: `node .claude/skills/codeindex/scripts/codeindex.mjs find <text>`.

Full reference: `.claude/skills/codeindex/SKILL.md`. Below, `CI` = `node .claude/skills/codeindex/scripts/codeindex.mjs`.

**Requirements:** Node.js ≥ 22 and Universal Ctags. If either is missing, install it when you have permission (`winget install OpenJS.NodeJS.LTS` / `winget install UniversalCtags.Ctags`; brew or apt elsewhere) or ask the user to install it. Never skip the index because a tool is missing.

**After changing code:** one-line doc comment on every new/changed public symbol → new folder/module? add a unit in `codeindex/codeindex.json` → `CI scan` → `CI todo` empty for what you touched → if a system's behaviour or the structure changed, update `codeindex/systems/<id>.md` or `codeindex/MAP.md` (bump version + changelog line).

**Plan first:** `CI plan` shows the phases, the current one and the next task. No plan → do not code: ask the user whether to build the plan together now or refine it from their ideas until they say it is ready (template: `.claude/skills/codeindex/templates/PLAN.md`). A request outside the plan → ask where it goes in the plan first. Tick tasks `[x]` only when their done criterion holds; `[-]` = deferred.

**Starting a session:** `CI plan` → read STATE → newest entries of `codeindex/CHANGELOG.md` → `CI changes` (work not logged yet; a WARNING means the previous session never closed: continue from its "In progress" note) → `CI scan --check` (exit 1 = previous agent forgot to scan: run `CI scan` and say so).

**Before each task:** one line under `## In progress` in `codeindex/STATE.md`: task, files, next step. It is the only trace if you run out of quota before closing.

**Closing a session** (also when you may run out of quota): `CI scan` → tick finished plan tasks → new entry at the top of `codeindex/CHANGELOG.md` (date, agent + model, summary, plan tasks, units, commits, notes for the next agent) → update `codeindex/STATE.md` (In progress back to `_Nothing._`) → commit. Do not edit generated files (`INDEX.md`, `units/*.md` outside their Notes block, `data/state.json`).
