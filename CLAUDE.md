# CLAUDE.md

## Workflow

- For each task: implement, present the diff for review, commit only after explicit approval.
- One reviewable unit per commit; do not batch unrelated work.
- npm only (never pnpm, yarn, bun). Node 26. Commit `package-lock.json`.

## Commits

- Subject-only, no body. Format: `area: imperative subject`.
- No `Co-Authored-By` or other self-attribution trailers.

## Code

- Comments default to none. Add only when the WHY is non-obvious (hidden constraint, subtle invariant, workaround).
- Code, comments and identifiers stay ASCII. UI text renders units with their symbols (° Ω °C µs ± ×); the run's line log, CLI commands and file contents stay as the tool writes them.
- Dashes are plain `-` everywhere: never `--`, never an em-dash. Applies to all writing (comments, docs, commit/PR text).
- No tracker/task numbers, plan references, or dates: state the substantive fact instead.
- No unrequested UX affordances: hints, guardrails and convenience controls only when asked for.
- Prettier owns formatting; Oxlint owns correctness. Do not add stylistic lint rules.

## Dependencies

- `@openservocore/client` is the wasm build of osc-client-web, consumed as a local path dependency (`file:../osc-client-web`). `@openservocore/client-ident` is osc-ident-web the same way (`file:../osc-ident-web`), loaded only on the identification run screen. `npm run wasm` builds both; osc-client-web and osc-ident-web must be checked out as sibling directories, and osc-client and osc-ident too for the test data.
