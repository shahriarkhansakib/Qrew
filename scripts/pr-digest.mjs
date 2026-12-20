#!/usr/bin/env node
// Short review digest of one pull request, from the GitHub REST API (`gh` must be signed in).
// Usage: node scripts/pr-digest.mjs <number> [owner/repo]   (default repo: shahriarkhansakib/Qrew)
// Prints state, CI (slow steps, failing tests), migration numbers and collisions, contract and
// module-key changes, and the latest comments, so a reviewer reads code only where it matters.
import { execFileSync } from 'node:child_process';

const [number, repo = 'shahriarkhansakib/Qrew'] = process.argv.slice(2);
if (!/^\d+$/.test(number ?? '')) {
  console.error('Usage: node scripts/pr-digest.mjs <number> [owner/repo]');
  process.exit(2);
}

const gh = (path, { raw = false } = {}) => {
  const out = execFileSync('gh', ['api', path], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return raw ? out : JSON.parse(out);
};
const pages = (path) => {
  const all = [];
  for (let page = 1; page < 20; page++) {
    const batch = gh(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
};
const secs = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 1000) : null);
const line = (s = '') => console.log(s);

const pr = gh(`repos/${repo}/pulls/${number}`);
const files = pages(`repos/${repo}/pulls/${number}/files`);
const commits = pages(`repos/${repo}/pulls/${number}/commits`);
const base = pr.base.ref;
const compare = gh(`repos/${repo}/compare/${base}...${pr.head.sha}`);

line(`#${number} ${pr.title}`);
line(
  `state=${pr.merged_at ? 'merged' : pr.state} draft=${pr.draft} mergeable=${pr.mergeable_state} ` +
    `behind_${base}=${compare.behind_by} files=${pr.changed_files} +${pr.additions}/-${pr.deletions}`,
);
const closes = (pr.body ?? '').match(/\b(?:closes|fixes|resolves)\s+#\d+/gi);
line(`closes: ${closes ? closes.join(', ') : 'MISSING (no "Closes #n" in the body)'}`);
const lastCommit = commits.at(-1)?.commit.committer.date;
line(`last commit: ${lastCommit ?? '-'}`);

// CI on the head commit.
line();
line('CI');
const runs = gh(`repos/${repo}/commits/${pr.head.sha}/check-runs`).check_runs;
for (const run of runs) {
  line(
    `  ${run.name}: ${run.conclusion ?? run.status} ${secs(run.started_at, run.completed_at) ?? '?'}s`,
  );
}
const actionRuns = gh(
  `repos/${repo}/actions/runs?head_sha=${pr.head.sha}&per_page=5`,
).workflow_runs;
for (const actionRun of actionRuns.slice(0, 1)) {
  for (const job of gh(`repos/${repo}/actions/runs/${actionRun.id}/jobs`).jobs) {
    const slow = job.steps
      .map((s) => ({ name: s.name, t: secs(s.started_at, s.completed_at), c: s.conclusion }))
      .filter((s) => (s.t ?? 0) >= 5 || s.c === 'failure');
    for (const s of slow) line(`    ${s.t ?? '?'}s ${s.c ?? 'running'}  ${s.name}`);
    if (job.conclusion === 'failure') {
      const log = gh(`repos/${repo}/actions/jobs/${job.id}/logs`, { raw: true })
        // biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colours
        .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
      const hits = log
        .split('\n')
        .map((l) => l.replace(/^\S+Z\s/, '').trim())
        .filter((l) => /^(FAIL|×)|AssertionError|##\[error\]|error TS\d+|Tests .*failed/.test(l));
      line('  failures:');
      for (const hit of [...new Set(hits)].slice(0, 12)) line(`    ${hit.slice(0, 200)}`);
    }
  }
}

// Migrations.
const migrationOf = (name) => name.match(/^apps\/api\/drizzle\/(\d{4})_[^/]+\.sql$/);
const prMigrations = files.filter((f) => migrationOf(f.filename) && f.status === 'added');
if (prMigrations.length > 0) {
  line();
  line('Migrations');
  const baseNames = new Map();
  try {
    for (const entry of gh(`repos/${repo}/contents/apps/api/drizzle?ref=${base}`)) {
      const m = entry.name.match(/^(\d{4})_.+\.sql$/);
      if (m) baseNames.set(m[1], entry.name);
    }
  } catch {
    // Not a repository with Drizzle migrations.
  }
  const baseMax = [...baseNames.keys()].sort().at(-1) ?? '-';
  for (const f of prMigrations) {
    const n = migrationOf(f.filename)[1];
    const name = f.filename.split('/').at(-1);
    const other = baseNames.get(n);
    const collision =
      other && other !== name
        ? `  COLLISION with ${base}'s ${other} (latest there: ${baseMax})`
        : '';
    line(`  ${f.filename}${collision}`);
  }
  const sql = prMigrations.flatMap((f) => (f.patch ?? '').split('\n'));
  // Cascades from a parent office or tenant are expected; anything else deserves a look.
  const risky = sql.filter(
    (l) =>
      /DROP |RENAME |ALTER COLUMN .* TYPE/i.test(l) ||
      (/ON DELETE cascade/i.test(l) && !/REFERENCES "public"\."(offices|tenants)"/.test(l)),
  );
  for (const l of risky.slice(0, 10)) line(`  check: ${l.slice(1, 180).trim()}`);
}

// Contracts and module keys (wiring copies these; strict enums break production wiring).
const contractFiles = files.filter((f) => /^packages\/contracts\/src\//.test(f.filename));
if (contractFiles.length > 0) {
  line();
  line('Contracts (wiring copies these)');
  for (const f of contractFiles) line(`  ${f.status} ${f.filename}`);
  const enumLines = contractFiles
    .flatMap((f) => (f.patch ?? '').split('\n'))
    .filter((l) => /^[+-].*(z\.enum|ACTIVE_|_KEYS|Schema = z\.enum)/.test(l));
  for (const l of enumLines.slice(0, 10)) line(`  enum: ${l.slice(0, 180)}`);
  if (files.some((f) => f.filename === 'packages/contracts/src/modules.ts')) {
    line('  modules.ts changed: if a module key is activated, merge with a wiring re-sync.');
  }
}

// Sensitive areas, so the reviewer knows which code to open.
const sensitive = files
  .map((f) => f.filename)
  .filter((n) =>
    /modules\/(authz|authn)\/|role-validation|route-helpers|guard|\.github\/workflows\/|container\.ts$|schema\.ts$|repository\.ts$/.test(
      n,
    ),
  );
if (sensitive.length > 0) {
  line();
  line('Read closely');
  for (const n of sensitive.slice(0, 15)) line(`  ${n}`);
}

// Latest comments, and whether the owner commented after the last commit.
const comments = pages(`repos/${repo}/issues/${number}/comments`).filter(
  (c) => !c.user.login.endsWith('[bot]'),
);
if (comments.length > 0) {
  line();
  line('Comments (latest 3)');
  for (const c of comments.slice(-3)) {
    line(`  ${c.created_at.slice(0, 16)} ${c.user.login}: ${c.body.split('\n')[0].slice(0, 140)}`);
  }
  const last = comments.at(-1);
  if (lastCommit && last.created_at > lastCommit && last.user.login === pr.base.repo.owner.login) {
    line('  NOTE: the owner commented after the last commit (review may be unaddressed).');
  }
}
