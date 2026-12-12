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
3. **Branch** from an up-to-date `main`: `git switch main && git pull --ff-only && git switch -c
   <type>/<n>-<slug>` (`feat|fix|chore|docs|refactor|test`, two to four words). To resume, switch to
   the branch and `git merge main`; never reuse a merged PR's branch.
4. **Plan** (at most a page; do not restate the issue): what you found, files and approach, schema or
   migration changes, the tests (happy / edge / error), open questions with your default answers.
   Write it to a temp file outside the repo and run `gh issue comment <n> --body-file <file>`, then
   **continue**. Stop and wait only when a question changes product behaviour or touches what
   root `AGENTS.md` says needs approval (module boundaries, authn/authz/isolation, schema
   architecture, major dependencies), or the owner asked you to wait.
5. **Implement**: follow the module layering in `.agents/rules/arch-boundaries.md`; contracts in
   `packages/contracts`; migrations only via `pnpm db:generate` then `pnpm db:migrate` (never edit an
   applied migration); every route authorized at the right scope. Tests in happy / edge / error
   sections (`testing-and-verification` skill). Create or update the module's `AGENTS.md` (What /
   How / Why) and run `pnpm agents:sync` after editing any `AGENTS.md` or `.agents/` file.
   Conventional commits, no AI attribution.
6. **Check** and fix until green: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`,
   `pnpm test:unit`; with Docker running also `pnpm db:migrate` and `pnpm test:integration`;
   `pnpm test:e2e` only when UI, proxy or auth flows changed. Never `--no-verify`; report skipped
   checks honestly.
7. **Review**: run the `reviewer` subagent (Claude Code) or go through
   [`references/review-checklist.md`](references/review-checklist.md) on
   `git diff origin/main...HEAD`. Fix blockers and should-fix items; list nits left open.
8. **Push and open a draft PR**: `git push -u origin <branch>`, then
   `gh pr create --draft --base main --title "<type>(<scope>): <what>" --body-file <file>` following
   `.github/PULL_REQUEST_TEMPLATE.md`, with `Closes #<n>`, gates marked PASSED / FAILED / NOT RUN, and
   a **Read these closely** line naming the hand-written logic files.
9. **Report**: PR URL, check results, review findings and what you did, anything left open. Never
   mark the PR ready and never merge it: the owner does both.
