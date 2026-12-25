import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  guideProblems,
  linkProblems,
  loweredRecord,
  relativeLinks,
  SIZE_RECORD,
  sizeProblems,
} from './repo-checks.mjs';

const BIG = 'apps/api/src/modules/ships/big.ts';
const lines = (count) => 'x\n'.repeat(count);

const GUIDES = [
  'apps/api/AGENTS.md',
  'apps/api/src/cli/AGENTS.md',
  'apps/api/src/composition/AGENTS.md',
  'apps/api/src/db/AGENTS.md',
  'apps/api/src/shared/AGENTS.md',
];

describe('repo checks', () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-checks-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true });
  });

  function write(file, text) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
    return file;
  }

  describe('happy paths', () => {
    it('accepts folders with a guide, working links and small files', () => {
      const files = [
        ...GUIDES,
        write('apps/api/src/modules/ships/AGENTS.md', 'See [the code](ship.ts#L1).'),
        write('apps/api/src/modules/ships/ship.ts', lines(600)),
      ];
      assert.deepEqual(guideProblems(files), []);
      assert.deepEqual(linkProblems(root, files.slice(-2)), []);
      assert.deepEqual(sizeProblems(root, files, {}), []);
    });

    it('accepts a longer file at its recorded size, and an exempt one with a reason', () => {
      const files = [write(BIG, lines(700)), write('packages/a/src/data.ts', lines(900))];
      const record = { files: { [BIG]: 700 }, exempt: { 'packages/a/src/data.ts': 'plain data' } };
      assert.deepEqual(sizeProblems(root, files, record), []);
    });
  });

  describe('edge cases', () => {
    it('asks for a guide in a new module or package without a list to edit', () => {
      const files = [...GUIDES, 'apps/api/src/modules/ships/index.ts', 'packages/new/package.json'];
      assert.deepEqual(
        guideProblems(files).map((problem) => problem.split(' ')[0]),
        ['apps/api/src/modules/ships/AGENTS.md', 'packages/new/AGENTS.md'],
      );
    });

    it('asks to lower the record of a file that shrank, and lowers it', () => {
      const files = [write(BIG, lines(650))];
      const record = { files: { [BIG]: 700 }, exempt: {} };
      assert.match(sizeProblems(root, files, record)[0], /shrank from 700 to 650/);
      assert.deepEqual(loweredRecord(root, files, record).files, { [BIG]: 650 });
    });

    it('drops a file from the record at the limit or when it is gone, and never raises one', () => {
      const small = write('packages/a/src/small.ts', lines(600));
      const files = [write(BIG, lines(800)), small];
      const record = { files: { [BIG]: 700, [small]: 610, 'packages/a/src/gone.ts': 700 } };
      assert.deepEqual(loweredRecord(root, files, record).files, { [BIG]: 700 });
    });

    it('leaves tests, the web app and generated code alone', () => {
      const files = [
        write('apps/api/src/big.test.ts', lines(900)),
        write('apps/api/tests/big.ts', lines(900)),
        write('apps/web/src/big.ts', lines(900)),
      ];
      assert.deepEqual(sizeProblems(root, files, {}), []);
    });

    it('reads links outside code only', () => {
      const text = [
        '[a](a.md#part) ![b](<b.png>) [c](c.md "Title")',
        '[web](https://example.com) [here](#here) [mail](mailto:a@b.test) [root](/x)',
        '`[d](d.md)`',
        '```md\n[e](e.md)\n```',
      ].join('\n');
      assert.deepEqual(relativeLinks(text), ['a.md', 'b.png', 'c.md']);
    });
  });

  describe('error cases', () => {
    it('names the file with a broken link', () => {
      const files = [
        write('docs/guide.md', '[x](../nowhere.md)'),
        write('README.md', '[x](no.md)'),
      ];
      assert.deepEqual(linkProblems(root, files), [
        'docs/guide.md: the link to ../nowhere.md points nowhere',
      ]);
    });

    it('names a missing guide', () => {
      assert.match(guideProblems(GUIDES.slice(1))[0], /^apps\/api\/AGENTS\.md is missing/);
    });

    it('names a new file of 601 lines, and a recorded file that grew', () => {
      const files = [write(BIG, lines(601)), write('packages/a/src/old.ts', lines(701))];
      const problems = sizeProblems(root, files, { files: { 'packages/a/src/old.ts': 700 } });
      assert.match(problems[0], /^apps\/api\/src\/modules\/ships\/big\.ts has 601 lines/);
      assert.match(problems[1], /^packages\/a\/src\/old\.ts grew from 700 to 701/);
    });

    it('refuses an exemption without a reason, and a record of a file that is gone', () => {
      const files = [write(BIG, lines(900))];
      const record = { exempt: { [BIG]: ' ' }, files: { 'packages/a/src/gone.ts': 700 } };
      const problems = sizeProblems(root, files, record);
      assert.match(problems[0], /gone\.ts is gone/);
      assert.ok(problems[1].endsWith(`without a reason in ${SIZE_RECORD}`));
    });
  });
});
