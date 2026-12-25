#!/usr/bin/env node
/**
 * Keeps the guides and the size of source files in order. Part of `pnpm agents:check`.
 *
 *   guides  every folder in GUIDED_PARENTS, and each of GUIDED_FOLDERS, has an AGENTS.md
 *   links   every relative link in an AGENTS.md or in docs/ points at something
 *   size    a backend source file has at most MAX_LINES lines; files that were longer when the rule
 *           came may only shrink, and scripts/file-size-record.json holds how long they are now
 *
 * Usage:
 *   node scripts/repo-checks.mjs                exit 1 and name every problem
 *   node scripts/repo-checks.mjs --write-sizes  lower the record of files that got shorter
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_LINES = 600;
export const SIZE_RECORD = 'scripts/file-size-record.json';

/** Every folder in here is a module or a package. */
const GUIDED_PARENTS = ['apps/api/src/modules', 'packages'];
const GUIDED_FOLDERS = [
  'apps/api',
  'apps/api/src/cli',
  'apps/api/src/composition',
  'apps/api/src/db',
  'apps/api/src/shared',
];

const SOURCE = /^(?:apps\/api|packages\/[^/]+)\/src\/.*\.ts$/;
const TEST = /\.test\.ts$/;

const posix = path.posix;

/** Tracked and new files, without the ignored and the deleted ones. */
export function listFiles(root) {
  const out = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return [...new Set(out.split('\0'))]
    .filter((file) => file && fs.existsSync(path.join(root, file)))
    .sort();
}

export function guideProblems(files) {
  const inside = GUIDED_PARENTS.flatMap((parent) =>
    files
      .filter((file) => file.startsWith(`${parent}/`))
      .map((file) => file.slice(parent.length + 1).split('/'))
      .filter((parts) => parts.length > 1)
      .map(([folder]) => `${parent}/${folder}`),
  );
  const present = new Set(files);
  return [...new Set([...GUIDED_FOLDERS, ...inside])]
    .filter((folder) => !present.has(`${folder}/AGENTS.md`))
    .map((folder) => `${folder}/AGENTS.md is missing: write What, How, Why and Guardrails`);
}

/** The targets of the relative links in a Markdown text, without code and without `#anchors`. */
export function relativeLinks(markdown) {
  const text = markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
  return [...text.matchAll(/\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/g)]
    .map(([, target]) => target)
    .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|#|\/)/i.test(target))
    .map((target) => decodeURIComponent(target.split('#')[0]));
}

export function linkProblems(root, files) {
  return files
    .filter((file) => posix.basename(file) === 'AGENTS.md' || /^docs\/.*\.md$/.test(file))
    .flatMap((file) =>
      relativeLinks(fs.readFileSync(path.join(root, file), 'utf8'))
        .filter((target) => !fs.existsSync(path.join(root, posix.dirname(file), target)))
        .map((target) => `${file}: the link to ${target} points nowhere`),
    );
}

function countLines(text) {
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

export function sizeProblems(root, files, record) {
  const { exempt = {}, files: recorded = {} } = record;
  const sources = new Set(files.filter((file) => SOURCE.test(file) && !TEST.test(file)));
  const problems = [];
  for (const file of sources) {
    if (file in exempt) continue;
    const lines = countLines(fs.readFileSync(path.join(root, file), 'utf8'));
    const limit = recorded[file];
    if (limit === undefined) {
      if (lines > MAX_LINES) {
        problems.push(`${file} has ${lines} lines, the limit is ${MAX_LINES}: split it`);
      }
    } else if (lines > limit) {
      problems.push(
        `${file} grew from ${limit} to ${lines} lines: it is over the limit of ${MAX_LINES}, so it ` +
          'may only shrink. Put the new code in its own file',
      );
    } else if (lines < limit) {
      problems.push(
        `${file} shrank from ${limit} to ${lines} lines: run \`pnpm size:record\` to keep that`,
      );
    }
  }
  for (const file of [...Object.keys(recorded), ...Object.keys(exempt)]) {
    if (!sources.has(file)) {
      problems.push(`${file} is gone: remove it from ${SIZE_RECORD} (\`pnpm size:record\`)`);
    }
  }
  for (const [file, reason] of Object.entries(exempt)) {
    if (typeof reason !== 'string' || !reason.trim()) {
      problems.push(`${file} is exempt from the size limit without a reason in ${SIZE_RECORD}`);
    }
  }
  return problems;
}

/** The record with lower numbers where files shrank; it never adds a file or raises a number. */
export function loweredRecord(root, files, record) {
  const present = new Set(files);
  const kept = Object.entries(record.files ?? {}).flatMap(([file, limit]) => {
    if (!present.has(file)) return [];
    const lines = countLines(fs.readFileSync(path.join(root, file), 'utf8'));
    return lines > MAX_LINES ? [[file, Math.min(limit, lines)]] : [];
  });
  const exempt = Object.entries(record.exempt ?? {}).filter(([file]) => present.has(file));
  return { exempt: Object.fromEntries(exempt), files: Object.fromEntries(kept) };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = listFiles(root);
  const recordFile = path.join(root, SIZE_RECORD);
  const record = JSON.parse(fs.readFileSync(recordFile, 'utf8'));

  if (process.argv.includes('--write-sizes')) {
    const lowered = loweredRecord(root, files, record);
    fs.writeFileSync(recordFile, `${JSON.stringify(lowered, null, 2)}\n`);
    console.log(`✓ ${SIZE_RECORD} is up to date`);
    return;
  }

  const problems = [
    ...guideProblems(files),
    ...linkProblems(root, files),
    ...sizeProblems(root, files, record),
  ];
  if (problems.length > 0) {
    console.error(problems.map((problem) => `✗ ${problem}`).join('\n'));
    process.exit(1);
  }
  console.log('✓ guides, links and file sizes are in order');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
