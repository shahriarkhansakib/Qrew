---
name: task
description: Take one GitHub issue from start to a draft pull request - read it, branch from main, post a plan on the issue, implement with tests, run the checks, review, push and open a draft PR into main. Use when asked to work on, implement or "/task" an issue number.
---

# /task <issue-number>

Follow the Git rules in the root `AGENTS.md` at every step. CI is the full gate; keep write-ups short.

1. **Read** `gh issue view <n> --comments`: the body and every comment (later comments can amend the plan).
2. **Refuse to start** and report when: `git status --porcelain` prints anything (never stash, reset
   or discard it); the issue is closed; an open PR already exists for `#<n>`; the latest comment
   says blocked or waiting; the issue has no **Acceptance criteria**.
3. **Branch** from the latest `origin/main`: `git fetch origin && git switch -c <type>/<n>-<slug>
   origin/main` (`feat|fix|chore|docs|refactor|test`, two to four words); never from a local `main`,
   which is usually checked out in another worktree. Keep a clean branch the owner already created
   for this issue. To resume, switch to the branch and `git merge origin/main`; never reuse a merged
   PR's branch. **Worktrees** (issues run in parallel, one worktree each, created and removed by the
   owner): stay in this folder and never touch another worktree; `.env*` are not copied (ask the
   owner); use **this worktree's own database** (`DATABASE_URL` in its `.env`, for example
   `qrew_wt_<n>`; the Docker Postgres is shared, so two test runs on one database break each other);
   pick a free port for `pnpm dev`; the stash is shared, so never pop another issue's stash.
4. **Plan** (at most a page; do not restate the issue): what you found, files and approach, schema or
   migration changes, the tests (happy / edge / error), open questions with your default answers.
   Read only the folders you will touch and their `AGENTS.md`; search large files (the permission
   catalog, repositories) with `rg` instead of reading them whole. Write the plan to a temp file
   outside the repo, run `gh issue comment <n> --body-file <file>`, then **continue**. Stop and wait
   only when a question changes product behaviour or touches what root `AGENTS.md` says needs
   approval (module boundaries, authn/authz/isolation, schema architecture, major dependencies), or
   the owner asked you to wait.
5. **Implement**: follow the module layering in `.agents/rules/arch-boundaries.md`; contracts in
   `packages/contracts`; migrations only via `pnpm db:generate` then `pnpm db:migrate` (never edit an
   applied migration); every route authorized at the right scope. Tests in happy / edge / error
   sections (`testing-and-verification` skill). While iterating, run only the test files you are
   writing (`pnpm --filter @qrew/api exec vitest run <path>`). Create or update the module's
   `AGENTS.md` (What / How / Why) and run `pnpm agents:sync` after editing any `AGENTS.md` or
   `.agents/` file. Commit once per finished step, not per edit (conventional commits, no AI attribution).
6. **Check once, at the end**: `pnpm format:check`, `pnpm lint:biome`, `pnpm agents:check`; with
   Docker running, `pnpm db:migrate` (only if the diff has a migration) and the integration test
   files the change adds or touches (`pnpm --filter @qrew/api exec vitest run --project integration
   <files>`). Do not run `pnpm typecheck`, `pnpm lint:arch` or `pnpm test:unit` by hand: the
   `pre-push` hook runs them on push. The full integration suite, build and E2E run in CI, which is
   the gate. Never `--no-verify`; report every check as PASSED / FAILED / NOT RUN honestly.
7. **Review** with the `reviewer` subagent (or [`references/review-checklist.md`](references/review-checklist.md)
   in other tools) **only when the diff touches** a migration, `modules/authz`, authn, route guards,
   tenant/office scoping in a repository, or money/stock writes. Otherwise skip it: the owner
   reviews every PR. Fix blockers and should-fix items; list nits left open.
8. **Push and open a draft PR**: `git push -u origin <branch>`, then
   `gh pr create --draft --base main --title "<type>(<scope>): <what>" --body-file <file>` following
   `.github/PULL_REQUEST_TEMPLATE.md`, with `Closes #<n>`, gates marked PASSED / FAILED / NOT RUN, and
   a **Read these closely** line naming the hand-written logic files. Keep the body short.
9. **Report**: PR URL, check results, review findings and what you did, anything left open. Never
   mark the PR ready and never merge it: the owner does both.
