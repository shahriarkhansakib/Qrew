#!/usr/bin/env node
/**
 * agent-guard: a Claude Code `PreToolUse` hook for the Bash and PowerShell tools.
 *
 * It is the second layer behind `permissions.deny` in `.claude/settings.json`: it parses the
 * whole command line (chains, pipes, groups, `if`/`for` blocks, subshells, `$(...)`, backticks,
 * heredocs, `bash -c`, `pwsh -Command`, `eval`, `iex`, wrappers such as `sudo` or `timeout`)
 * and blocks the hard rules from the root AGENTS.md (Git -> Hard rules):
 *
 *   git push --force / -f / --force-with-lease / +refspec / --mirror / --all
 *   git push to main (explicit refspec, HEAD:main, or a bare push while on main)
 *   git push --delete / -d / :branch / --prune, gh api DELETE or PATCH .../git/refs/...
 *   git push --no-verify, git commit --no-verify / -n, core.hooksPath, HUSKY=0
 *   git rebase, git pull --rebase, git reset --hard
 *   git switch --discard-changes / -f / --force, git branch -D / -f / --force / -M / -C
 *   discarding local work: git restore of the whole tree (`.`, `:/`, `*`), git checkout -f /
 *   --force / -- ., git clean -f, git stash drop / clear, clean.requireForce
 *   git worktree remove / move (worktrees belong to the user; another session may work there)
 *   git config / git -c for core.hooksPath, alias.*, pull.rebase and push settings
 *   gh pr merge, gh pr ready, gh pr review --approve
 *   gh api .../merge, .../merges, .../ready_for_review, approving reviews, graphql mutations
 *
 * Fail closed: a git or gh command that cannot be checked (unparseable, or whose options or
 * refspecs are built at run time) is blocked, and so is a shell that reads its script from
 * stdin, `eval`, `bash -c` or `iex` with a run-time payload, or `xargs` feeding git or gh.
 * Fail open: a malformed hook payload is allowed, with a warning on stderr.
 *
 * It is a best-effort speed bump, not a security boundary (a git alias set up earlier, a script
 * file, or a program that runs git itself gets around it). GitHub's protect-main ruleset is the
 * real enforcement.
 *
 * Exit codes (Claude Code hook protocol): 0 allow, 2 block (stderr is shown to the agent).
 * Tests: scripts/agent-guard.test.mjs (`pnpm test:scripts`).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MENTIONS_GIT_OR_GH = /(^|[^\w.-])(git|gh)(\.exe)?(?![\w-])/i;
const MAX_DEPTH = 5;

class ParseError extends Error {}

const mentionsGitOrGh = (text) => MENTIONS_GIT_OR_GH.test(text);
const joinText = (words) => words.map((w) => w.text).join(' ');

// ---------------------------------------------------------------------------------------------
// Tokenizer: turns a bash or PowerShell command line into simple commands (arrays of words).
// A word is { text, dynamic }: `dynamic` means its value is only known at run time ($variable,
// substitution, brace expansion, ANSI-C quoting, PowerShell splatting or expression).
// Commands inside $(...), backticks and PowerShell (...) are added to the same list.
// ---------------------------------------------------------------------------------------------

class Parser {
  constructor(src, shell) {
    this.src = src;
    this.ps = shell === 'powershell';
    this.shell = shell;
    this.i = 0;
    this.commands = [];
    this.heredocs = [];
  }

  parse() {
    this.parseList(false);
    if (this.heredocs.length) throw new ParseError('unterminated heredoc');
    return this.commands;
  }

  parseList(nested) {
    const { src, ps } = this;
    let words = [];
    let word = null;
    let skipNext = false;
    let depth = 0;
    const cur = () => {
      word ??= { text: '', dynamic: false };
      return word;
    };
    const endWord = () => {
      if (!word) return;
      if (skipNext) skipNext = false;
      else words.push(word);
      word = null;
    };
    const endCommand = () => {
      endWord();
      if (words.length) this.commands.push(words);
      words = [];
      skipNext = false;
    };
    const substitution = () => {
      const w = cur();
      const start = this.i;
      this.i++;
      this.parseList(true);
      w.text += src.slice(start, this.i);
      w.dynamic = true;
    };

    while (this.i < src.length) {
      const c = src[this.i];
      const next = src[this.i + 1] ?? '';
      if (c === '\n') {
        endCommand();
        this.i++;
        this.readHeredocBodies();
      } else if (c === ' ' || c === '\t' || c === '\r') {
        endWord();
        this.i++;
      } else if (!ps && c === '&' && next === '>') {
        // &> and &>> redirect stdout and stderr; they do not end the command
        endWord();
        this.i += src[this.i + 2] === '>' ? 3 : 2;
        skipNext = true;
      } else if (c === ';' || c === '|' || c === '&') {
        endCommand();
        this.i++;
      } else if (c === '(') {
        if (ps && (word || words.length)) {
          substitution(); // a PowerShell expression in argument position
        } else {
          endCommand();
          depth++;
          this.i++;
        }
      } else if (c === ')') {
        endCommand();
        this.i++;
        if (depth > 0) depth--;
        else if (nested) return;
      } else if (c === '{' || c === '}') {
        this.readBrace(c, word, cur, endCommand);
      } else if (c === '#' && !word) {
        while (this.i < src.length && src[this.i] !== '\n') this.i++;
      } else if (ps && c === '<' && next === '#') {
        const end = src.indexOf('#>', this.i + 2);
        if (end === -1) throw new ParseError('unterminated <# comment');
        endWord();
        this.i = end + 2;
      } else if (c === '<' || c === '>') {
        if (word && /^\d+$/.test(word.text))
          word = null; // a file descriptor such as 2>
        else endWord();
        if (!ps && src.startsWith('<<<', this.i)) {
          this.i += 3;
          skipNext = true;
        } else if (!ps && src.startsWith('<<', this.i)) {
          this.i += 2;
          if (src[this.i] === '-') this.i++;
          this.readHeredocDelimiter();
        } else {
          this.i++;
          if (src[this.i] === '>') this.i++;
          if (src[this.i] === '&') {
            this.i++;
            while (/[\d-]/.test(src[this.i] ?? '')) this.i++;
          } else if (src[this.i] !== '(') {
            skipNext = true;
          }
        }
      } else if (ps && c === '@' && (next === "'" || next === '"')) {
        this.readHereString(cur());
      } else if (ps && c === '@' && /[A-Za-z_]/.test(next)) {
        cur().dynamic = true; // splatting: @args
        cur().text += c;
        this.i++;
      } else if (c === "'") {
        this.readSingleQuoted(cur());
      } else if (c === '"') {
        this.readDoubleQuoted(cur());
      } else if (!ps && c === '\\') {
        if (next !== '\n') cur().text += next;
        this.i += 2;
      } else if (ps && c === '`') {
        if (next !== '\n') cur().text += next;
        this.i += 2;
      } else if (!ps && c === '`') {
        this.readBackticks(cur());
      } else if (c === '$' && this.readDollar(cur(), false)) {
        // substitution or ANSI-C string handled
      } else {
        cur().text += c;
        this.i++;
      }
    }
    endCommand();
    if (nested) throw new ParseError('unterminated $(');
  }

  /** `{` and `}`: command groups and script blocks, or brace expansion inside a bash word. */
  readBrace(c, word, cur, endCommand) {
    const { src, ps } = this;
    const next = src[this.i + 1] ?? '';
    if (ps) {
      const opening = c === '{';
      const inWord = word && (opening ? /[$@]$/.test(word.text) : unbalanced(word.text));
      if (inWord) {
        cur().text += c;
      } else {
        endCommand(); // a script block boundary
      }
      this.i++;
      return;
    }
    if (c === '}') {
      if (word) cur().text += c;
      else endCommand();
      this.i++;
      return;
    }
    if (!word && (next === '' || /\s/.test(next))) {
      endCommand(); // a { ...; } group
      this.i++;
      return;
    }
    // Brace expansion ({a,b} or {1..3}) produces words only known at run time.
    const close = src.slice(this.i).search(/[}\s]/);
    const inner = close === -1 ? '' : src.slice(this.i + 1, this.i + close);
    if (src[this.i + close] === '}' && (inner.includes(',') || inner.includes('..'))) {
      cur().dynamic = true;
    }
    cur().text += c;
    this.i++;
  }

  readSingleQuoted(w) {
    const { src } = this;
    this.i++;
    for (;;) {
      const end = src.indexOf("'", this.i);
      if (end === -1) throw new ParseError('unterminated single quote');
      w.text += src.slice(this.i, end);
      this.i = end + 1;
      if (this.ps && src[this.i] === "'") {
        w.text += "'";
        this.i++;
        continue;
      }
      return;
    }
  }

  readDoubleQuoted(w) {
    const { src, ps } = this;
    this.i++;
    for (;;) {
      if (this.i >= src.length) throw new ParseError('unterminated double quote');
      const d = src[this.i];
      if (d === '"') {
        this.i++;
        if (ps && src[this.i] === '"') {
          w.text += '"';
          this.i++;
          continue;
        }
        return;
      }
      if (!ps && d === '\\' && '"\\$`\n'.includes(src[this.i + 1] ?? '')) {
        if (src[this.i + 1] !== '\n') w.text += src[this.i + 1];
        this.i += 2;
      } else if (ps && d === '`') {
        w.text += src[this.i + 1] ?? '';
        this.i += 2;
      } else if (!ps && d === '`') {
        this.readBackticks(w);
      } else if (!(d === '$' && this.readDollar(w, true))) {
        w.text += d;
        this.i++;
      }
    }
  }

  /** At `$`. Returns true when it consumed a `$(...)` substitution or a `$'...'` string. */
  readDollar(w, inDoubleQuotes) {
    const { src } = this;
    const next = src[this.i + 1] ?? '';
    if (next === '(') {
      const start = this.i;
      this.i += 2;
      this.parseList(true);
      w.text += src.slice(start, this.i);
      w.dynamic = true;
      return true;
    }
    if (!this.ps && !inDoubleQuotes && next === "'") {
      // ANSI-C quoting: $'...' with backslash escapes
      let j = this.i + 2;
      let text = '';
      while (j < src.length && src[j] !== "'") {
        if (src[j] === '\\') {
          text += src[j + 1] ?? '';
          j += 2;
        } else {
          text += src[j];
          j++;
        }
      }
      if (j >= src.length) throw new ParseError("unterminated $'");
      w.text += text;
      w.dynamic = true;
      this.i = j + 1;
      return true;
    }
    if (!this.ps && !inDoubleQuotes && next === '"') {
      w.dynamic = true; // $"..." locale translation
      this.i++;
      return true;
    }
    if (/[A-Za-z_{?@*#$!0-9]/.test(next)) w.dynamic = true;
    return false;
  }

  readBackticks(w) {
    const { src } = this;
    let end = this.i + 1;
    while (end < src.length && src[end] !== '`') end += src[end] === '\\' ? 2 : 1;
    if (end >= src.length) throw new ParseError('unterminated backtick');
    const inner = src.slice(this.i + 1, end).replace(/\\`/g, '`');
    this.commands.push(...new Parser(inner, this.shell).parse());
    w.text += src.slice(this.i, end + 1);
    w.dynamic = true;
    this.i = end + 1;
  }

  readHereString(w) {
    const { src } = this;
    const quote = src[this.i + 1];
    const match = new RegExp(`\\r?\\n${quote}@`).exec(src.slice(this.i));
    if (!match) throw new ParseError('unterminated here-string');
    w.text += src.slice(this.i + 2, this.i + match.index).replace(/^[ \t]*\r?\n/, '');
    this.i += match.index + match[0].length;
  }

  readHeredocDelimiter() {
    const { src } = this;
    while (src[this.i] === ' ' || src[this.i] === '\t') this.i++;
    let delim = '';
    while (this.i < src.length && !/[\s;|&<>()]/.test(src[this.i])) {
      if (src[this.i] !== "'" && src[this.i] !== '"' && src[this.i] !== '\\') delim += src[this.i];
      this.i++;
    }
    if (!delim) throw new ParseError('heredoc without a delimiter');
    this.heredocs.push(delim);
  }

  readHeredocBodies() {
    const { src } = this;
    while (this.heredocs.length) {
      const delim = this.heredocs.shift();
      for (;;) {
        if (this.i >= src.length) throw new ParseError('unterminated heredoc');
        const nl = src.indexOf('\n', this.i);
        const line = src.slice(this.i, nl === -1 ? src.length : nl);
        this.i = nl === -1 ? src.length : nl + 1;
        if (line.trim() === delim) break;
      }
    }
  }
}

/** True when a word has more `{` than `}`, so a following `}` belongs to it. */
function unbalanced(text) {
  let n = 0;
  for (const ch of text) n += ch === '{' ? 1 : ch === '}' ? -1 : 0;
  return n > 0;
}

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

const FORCE = 'force-pushing is forbidden';
const DELETE_REMOTE = 'deleting remote branches is forbidden';
const NO_VERIFY =
  'skipping git hooks (--no-verify, -n, HUSKY=0, core.hooksPath) is forbidden; if a hook fails, stop and ask';
const PUSH_MAIN = 'pushing to main is forbidden; push your issue branch and open a PR';
const REBASE =
  '`git rebase` and `git pull --rebase` are forbidden; merge main into your branch instead';
const RUNTIME = 'cannot be checked because part of it is only known at run time';

/** True when `name` is `full` or an abbreviation of it (at least `min` chars). */
const abbrev = (name, full, min) => name.length >= min && full.startsWith(name);

/** Shell keywords and group markers that can precede a command. */
const KEYWORDS = new Set([
  '!',
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'do',
  'done',
  'while',
  'until',
  'for',
  'case',
  'esac',
  'select',
  'function',
  'elseif',
  'foreach',
  'switch',
  'try',
  'catch',
  'finally',
]);

/** Commands that run the rest of their arguments as a command, with their value options. */
const WRAPPERS = new Map([
  ['sudo', ['-u', '-g', '-C', '-D', '-h', '-p', '-U', '-r', '-t', '-T', '-R', '--user', '--group']],
  ['doas', ['-u', '-C']],
  ['env', ['-u', '-C', '--unset', '--chdir']],
  ['command', []],
  ['builtin', []],
  ['exec', ['-a']],
  ['time', ['-f', '-o']],
  ['nice', ['-n', '--adjustment']],
  ['nohup', []],
  ['timeout', ['-s', '-k', '--signal', '--kill-after']],
  ['stdbuf', ['-i', '-o', '-e']],
  ['xargs', ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a']],
  ['npx', ['-p', '--package']],
  ['pnpx', []],
  ['bunx', []],
]);
/** Wrappers whose first non-option argument is not the command (timeout's duration). */
const WRAPPER_POSITIONALS = new Map([['timeout', 1]]);

const FORBIDDEN_CONFIG = [
  [/^core\.hookspath$/i, NO_VERIFY],
  [/^alias\./i, 'defining git aliases is forbidden (they can hide forbidden commands)'],
  [/^(pull\.rebase|branch\..+\.rebase|rebase\.autosquash)$/i, REBASE],
  [
    /^(push\.default|remote\..+\.push|remote\..+\.mirror)$/i,
    'changing what git push sends is forbidden',
  ],
  [
    /^clean\.requireforce$/i,
    'changing clean.requireForce is forbidden: it lets `git clean` delete untracked local work',
  ],
];

const configKeyReason = (key) => FORBIDDEN_CONFIG.find(([re]) => re.test(key))?.[1] ?? null;

function commandName(word) {
  const base = word.text.replace(/\\/g, '/').split('/').pop().toLowerCase();
  return base.replace(/\.(exe|cmd|bat)$/, '');
}

function analyzeCommand(words, ctx) {
  if (words.some((w) => /^HUSKY=0?$/.test(w.text) || /env:HUSKY/i.test(w.text))) {
    return `${NO_VERIFY} (HUSKY=0 turns the git hooks off)`;
  }
  let i = 0;
  let viaXargs = false;
  for (;;) {
    while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i].text)) i++;
    if (i >= words.length) return null;
    const name = commandName(words[i]);
    if (KEYWORDS.has(name) || words[i].text === '{' || words[i].text === '}') {
      i++;
      continue;
    }
    if (name === 'pnpm' || name === 'yarn' || name === 'bun') {
      if (['exec', 'dlx', 'x'].includes(words[i + 1]?.text)) {
        i += 2;
        while (i < words.length && words[i].text.startsWith('-')) i++;
        continue;
      }
      break;
    }
    if (!WRAPPERS.has(name)) break;
    const valued = WRAPPERS.get(name);
    if (name === 'xargs') viaXargs = true;
    let skip = WRAPPER_POSITIONALS.get(name) ?? 0;
    i++;
    while (i < words.length) {
      const t = words[i].text;
      if (name === 'env' && (t === '-S' || t.startsWith('--split-string'))) {
        return ctx.nestedWords(words.slice(i + 1), 'bash');
      }
      if (t.startsWith('-') && t !== '-') {
        i += valued.includes(t) ? 2 : 1;
      } else if (/^[A-Za-z_]\w*=/.test(t)) {
        i++;
      } else if (skip > 0) {
        skip--;
        i++;
      } else {
        break;
      }
    }
  }

  const head = words[i];
  const args = words.slice(i + 1);
  if (head.dynamic) return mentionsGitOrGh(head.text) ? `this command ${RUNTIME}` : null;
  const name = commandName(head);
  if (viaXargs && (name === 'git' || name === 'gh')) {
    return `xargs feeding ${name} ${RUNTIME} (xargs adds arguments from its input)`;
  }
  switch (name) {
    case 'git':
      return analyzeGit(args, ctx);
    case 'gh':
      return analyzeGh(args);
    case 'bash':
    case 'sh':
    case 'zsh':
    case 'dash':
    case 'ksh':
      return analyzeShell(args, ctx);
    case 'pwsh':
    case 'powershell':
      return analyzePwsh(args, name, ctx);
    case 'cmd': {
      const k = args.findIndex((w) => /^\/[ck]$/i.test(w.text));
      return k === -1 ? null : ctx.nestedWords(args.slice(k + 1), 'bash');
    }
    case 'eval':
      return ctx.nestedWords(args, 'bash');
    case 'invoke-expression':
    case 'iex':
      return ctx.nestedWords(
        args.filter((w) => !/^-command$/i.test(w.text)),
        'powershell',
      );
    case 'watch': {
      let k = 0;
      while (k < args.length && args[k].text.startsWith('-'))
        k += /^-[ndq]$/.test(args[k].text) ? 2 : 1;
      return ctx.nestedWords(args.slice(k), 'bash');
    }
    case 'find': {
      const k = args.findIndex((w) => /^-(exec|execdir|ok|okdir)$/.test(w.text));
      return k !== -1 && mentionsGitOrGh(joinText(args.slice(k + 1)))
        ? `find -exec running git or gh ${RUNTIME}`
        : null;
    }
    default:
      return null;
  }
}

/** A shell: inspect its -c script, or fail closed when it reads a script from stdin. */
function analyzeShell(args, ctx) {
  const valued = new Set(['-o', '-O', '+o', '+O', '--rcfile', '--init-file']);
  for (let k = 0; k < args.length; k++) {
    const t = args[k].text;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) {
      let s = k + 1;
      if (args[s]?.text === '--') s++;
      return args[s] ? ctx.nestedWords([args[s]], 'bash') : null;
    }
    if (valued.has(t)) k++;
    else if (t === '-s' || t === '-') break;
    else if (!t.startsWith('-') && !t.startsWith('+')) return null; // runs a script file
  }
  return mentionsGitOrGh(ctx.top)
    ? `a shell reading git or gh commands from stdin ${RUNTIME}`
    : null;
}

/** pwsh / powershell parameters: [full name, short aliases, kind]. Prefixes are accepted too. */
const PWSH_PARAMS = [
  ['-commandwithargs', ['-cwa'], 'command'],
  ['-command', ['-c'], 'command'],
  ['-encodedcommand', ['-e', '-ec', '-en', '-enc'], 'encoded'],
  ['-file', ['-f'], 'file'],
  ['-executionpolicy', ['-ex', '-ep'], 'value'],
  ['-workingdirectory', ['-wd', '-wo'], 'value'],
  ['-windowstyle', ['-w', '-wi'], 'value'],
  ['-inputformat', ['-inp', '-if', '-in'], 'value'],
  ['-outputformat', ['-o', '-of', '-ou'], 'value'],
  ['-configurationname', ['-config', '-con'], 'value'],
  ['-version', ['-v'], 'value'],
  ['-custompipename', ['-cu'], 'value'],
  ['-settingsfile', ['-settings', '-se'], 'value'],
  ['-psconsolefile', ['-ps'], 'value'],
  ['-encodedarguments', ['-ea'], 'value'],
  ['-noprofile', ['-nop'], 'flag'],
  ['-nologo', ['-nol'], 'flag'],
  ['-noninteractive', ['-noni'], 'flag'],
  ['-noexit', ['-noe'], 'flag'],
  ['-noprofileloadtime', [], 'flag'],
  ['-sta', [], 'flag'],
  ['-mta', [], 'flag'],
  ['-login', ['-l'], 'flag'],
  ['-interactive', ['-i'], 'flag'],
  ['-help', ['-h', '-?'], 'flag'],
];

function pwshParam(arg) {
  const a = arg.toLowerCase().replace(/:$/, '');
  return (
    PWSH_PARAMS.find(([, aliases]) => aliases.includes(a)) ??
    PWSH_PARAMS.find(([full]) => a.length >= 4 && full.startsWith(a))
  );
}

function analyzePwsh(args, name, ctx) {
  for (let k = 0; k < args.length; k++) {
    const t = args[k].text;
    if (!t.startsWith('-')) {
      // Windows PowerShell treats a bare argument as -Command; pwsh treats it as -File.
      return name === 'powershell' ? ctx.nestedWords(args.slice(k), 'powershell') : null;
    }
    const param = pwshParam(t);
    if (!param) {
      return mentionsGitOrGh(joinText(args)) ? `${name} with option ${t} ${RUNTIME}` : null;
    }
    const kind = param[2];
    if (kind === 'command') {
      const rest = args.slice(k + 1);
      if (rest.length === 1 && rest[0].text === '-') {
        return mentionsGitOrGh(ctx.top) ? `${name} reading commands from stdin ${RUNTIME}` : null;
      }
      return ctx.nestedWords(rest, 'powershell');
    }
    if (kind === 'encoded') {
      const value = args[k + 1];
      if (!value || value.dynamic) return `${name} -EncodedCommand ${RUNTIME}`;
      return ctx.nested(Buffer.from(value.text, 'base64').toString('utf16le'), 'powershell');
    }
    if (kind === 'file') return null;
    if (kind === 'value') k++;
  }
  return mentionsGitOrGh(ctx.top) ? `${name} reading commands from stdin ${RUNTIME}` : null;
}

function analyzeGit(args, ctx) {
  let i = 0;
  let dir = null;
  while (i < args.length && args[i].text.startsWith('-')) {
    const t = args[i].text;
    if (t === '-C') {
      dir = args[i + 1]?.text ?? null;
      i += 2;
    } else if (t === '-c' || t === '--config-env' || /^--config-env=/.test(t)) {
      const setting = t.includes('=') ? t.slice(t.indexOf('=') + 1) : (args[i + 1]?.text ?? '');
      if (t.includes('=') ? args[i].dynamic : args[i + 1]?.dynamic) return `git -c ${RUNTIME}`;
      const reason = configKeyReason(setting.split('=')[0]);
      if (reason) return reason;
      i += t.includes('=') ? 1 : 2;
    } else if (['--git-dir', '--work-tree', '--namespace'].includes(t)) {
      i += 2;
    } else {
      i++;
    }
  }
  const sub = args[i];
  if (!sub) return null;
  if (sub.dynamic) return `this git command ${RUNTIME}`;
  const rest = args.slice(i + 1);
  const anyDynamic = rest.some((w) => w.dynamic);
  const longNames = rest.map((w) => w.text).filter((t) => t.startsWith('--'));
  switch (sub.text) {
    case 'push':
      return analyzePush(rest, ctx, dir);
    case 'commit':
      return analyzeCommit(rest);
    case 'config':
      return analyzeConfig(rest);
    case 'rebase':
      return REBASE;
    case 'pull':
      if (anyDynamic) return `this git pull ${RUNTIME}`;
      if (
        rest.some((w) => w.text === '-r') ||
        longNames.some((t) => {
          const [name, value] = t.split('=');
          return abbrev(name, '--rebase', 5) && !/^false$/i.test(value ?? '');
        })
      ) {
        return REBASE;
      }
      return null;
    case 'reset':
      if (anyDynamic) return `this git reset ${RUNTIME}`;
      return longNames.some((t) => abbrev(t, '--hard', 4))
        ? '`git reset --hard` is forbidden'
        : null;
    case 'switch':
      return analyzeSwitch(rest);
    case 'branch':
      return analyzeBranch(rest);
    case 'restore':
      return analyzeRestore(rest);
    case 'checkout':
      return analyzeCheckout(rest);
    case 'clean':
      return analyzeClean(rest);
    case 'stash':
      return analyzeStash(rest);
    case 'worktree':
      return analyzeWorktree(rest);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Commands that discard local work (this repo's addition to main's guard). Each one can throw
// away uncommitted or untracked changes that may belong to the user, not to the agent.
// ---------------------------------------------------------------------------------------------

const RESTORE_TREE =
  '`git restore` of the whole tree (`.`, `..`, `:/`, `*`) is forbidden: it discards local work in every file; restore only single files you changed yourself';
const CHECKOUT_FORCE = '`git checkout -f` / `--force` is forbidden: it discards local work';
const CHECKOUT_TREE =
  '`git checkout -- .` / `..` (the whole tree) is forbidden: it discards local work in every file';
const CLEAN =
  '`git clean -f` is forbidden: it deletes untracked files, which may be local work; ask the user';
const STASH = '`git stash drop` / `clear` is forbidden: it deletes stashed local work';

/**
 * Pathspecs that can cover the whole working tree: only `.` and `..` segments, optionally ending in
 * `/` or `/*` (`.`, `./`, `./*`, `..`, `../..`, `../../*`, `./..`; from a subfolder or with
 * `git -C`, `..` reaches the top), plus `*`, `:/`, `:/*` and `:(top)`. A named file or folder
 * (`../README.md`, `apps/`) does not match: restoring a named folder stays allowed on purpose.
 */
const WHOLE_TREE = /^(?:\.{1,2}(?:\/\.{1,2})*\/?\*?|\*|:\/[.*]?|:\(top\)[.*]?)$/;

/**
 * Splits `rest` into option words and pathspecs (every non-option word, and every word after
 * `--`). `valued` lists the options whose value is the next word; that value is skipped.
 */
function splitPathspecs(rest, valued) {
  const options = [];
  const pathspecs = [];
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k].text;
    if (t === '--') {
      pathspecs.push(...rest.slice(k + 1).map((w) => w.text));
      break;
    }
    if (t.startsWith('-') && t.length > 1) {
      options.push(t);
      if (valued.has(t)) k++;
    } else {
      pathspecs.push(t);
    }
  }
  return { options, pathspecs };
}

function analyzeRestore(rest) {
  const { options, pathspecs } = splitPathspecs(rest, new Set(['-s', '--source']));
  const has = (short, long) =>
    options.some((t) =>
      t.startsWith('--') ? abbrev(t.split('=')[0], long, 4) : t.slice(1).includes(short),
    );
  // `--staged` alone only unstages; the working tree is touched by default or with --worktree.
  if (has('S', '--staged') && !has('W', '--worktree')) return null;
  // A run-time pathspec could be `.`, so it cannot be checked.
  if (rest.some((w) => w.dynamic)) return `this git restore ${RUNTIME}`;
  if (options.some((t) => abbrev(t.split('=')[0], '--pathspec-from-file', 4))) {
    return RESTORE_TREE;
  }
  return pathspecs.some((p) => WHOLE_TREE.test(p)) ? RESTORE_TREE : null;
}

function analyzeCheckout(rest) {
  // A run-time word could be `-f` or `.`, so it cannot be checked. Use `git switch` for branches.
  if (rest.some((w) => w.dynamic)) return `this git checkout ${RUNTIME}`;
  const valued = new Set(['-b', '-B', '--orphan', '--conflict']);
  const { options, pathspecs } = splitPathspecs(rest, valued);
  for (const t of options) {
    if (t.startsWith('--')) {
      const name = t.split('=')[0];
      if (abbrev(name, '--force', 4)) return CHECKOUT_FORCE;
      if (abbrev(name, '--pathspec-from-file', 4)) return CHECKOUT_TREE;
    } else {
      for (const c of t.slice(1)) {
        if (c === 'f') return CHECKOUT_FORCE;
        if (c === 'b' || c === 'B') break; // the rest of the word is the branch name
      }
    }
  }
  return pathspecs.some((p) => WHOLE_TREE.test(p)) ? CHECKOUT_TREE : null;
}

function analyzeClean(rest) {
  if (rest.some((w) => w.dynamic)) return `this git clean ${RUNTIME}`;
  const { options } = splitPathspecs(rest, new Set(['-e', '--exclude']));
  const forces = options.some((t) =>
    t.startsWith('--') ? abbrev(t.split('=')[0], '--force', 4) : t.slice(1).includes('f'),
  );
  return forces ? CLEAN : null;
}

function analyzeStash(rest) {
  const sub = rest.find((w) => !w.text.startsWith('-'));
  if (!sub) return null;
  if (sub.dynamic) return `this git stash ${RUNTIME}`;
  return sub.text === 'drop' || sub.text === 'clear' ? STASH : null;
}

const WORKTREE =
  '`git worktree remove` / `move` is forbidden: worktrees belong to the user, and another session may have local work there';

/** Creating and listing worktrees is fine; removing or moving one is the user's job. */
function analyzeWorktree(rest) {
  const sub = rest.find((w) => !w.text.startsWith('-'));
  if (!sub) return null;
  if (sub.dynamic) return `this git worktree ${RUNTIME}`;
  return sub.text === 'remove' || sub.text === 'move' ? WORKTREE : null;
}

const DISCARD =
  '`git switch --discard-changes` / `-f` is forbidden: it throws away uncommitted work';
const BRANCH_FORCE =
  '`git branch -D` / `-f` / `-M` / `-C` is forbidden: it can delete or overwrite a branch and its unmerged work';

/**
 * A word git would read as an option or a branch name, but whose text is only known at run time,
 * could be a forbidden flag. Option values (skipped by the callers) and words after `--` are safe.
 */
const runtimeOption = ({ text, dynamic }) =>
  dynamic && !(text.startsWith('--') && text.includes('=') && !text.split('=')[0].includes('$'));

function analyzeSwitch(rest) {
  const valued = new Set(['--create', '--force-create', '--orphan', '--conflict']);
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k].text;
    if (t === '--') break;
    if (runtimeOption(rest[k])) return `this git switch ${RUNTIME}`;
    if (t.startsWith('--')) {
      const name = t.split('=')[0];
      // `--force` exactly: `--force-create` (-C) only resets the branch it creates.
      if (name === '--force' || abbrev(name, '--discard-changes', 4)) return DISCARD;
      if (valued.has(name) && !t.includes('=')) k++;
    } else if (t.startsWith('-') && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        if (t[j] === 'f') return DISCARD;
        if (t[j] === 'c' || t[j] === 'C') {
          if (j === t.length - 1) k++;
          break;
        }
      }
    }
  }
  return null;
}

function analyzeBranch(rest) {
  const valued = new Set([
    '--set-upstream-to',
    '--contains',
    '--no-contains',
    '--merged',
    '--no-merged',
    '--points-at',
    '--format',
    '--sort',
  ]);
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k].text;
    if (t === '--') break;
    if (runtimeOption(rest[k])) return `this git branch ${RUNTIME}`;
    if (t.startsWith('--')) {
      const name = t.split('=')[0];
      if (abbrev(name, '--force', 6)) return BRANCH_FORCE;
      if (valued.has(name) && !t.includes('=')) k++;
    } else if (t.startsWith('-') && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        if ('DfMC'.includes(t[j])) return BRANCH_FORCE;
        if (t[j] === 'u') {
          if (j === t.length - 1) k++;
          break;
        }
      }
    }
  }
  return null;
}

/** The refspec `"$(git branch --show-current)"` is allowed: it is the current branch. */
const CURRENT_BRANCH_SUBST = /^\$\(git (branch --show-current|rev-parse --abbrev-ref HEAD)\)$/;

function analyzePush(rest, ctx, dir) {
  const positional = [];
  let endOfOptions = false;
  for (let k = 0; k < rest.length; k++) {
    const w = rest[k];
    const t = w.text;
    if (w.dynamic && !(positional.length >= 1 && CURRENT_BRANCH_SUBST.test(t))) {
      return `this git push ${RUNTIME}`;
    }
    if (!endOfOptions && t === '--') {
      endOfOptions = true;
    } else if (!endOfOptions && t.startsWith('--')) {
      const name = t.split('=')[0];
      if (abbrev(name, '--force', 5) || name.startsWith('--force')) return FORCE;
      if (abbrev(name, '--mirror', 4)) return '`git push --mirror` is forbidden (it force-pushes)';
      if (abbrev(name, '--all', 4) || abbrev(name, '--branches', 4)) {
        return '`git push --all` is forbidden (it can push main)';
      }
      if (abbrev(name, '--delete', 4) || abbrev(name, '--prune', 4)) return DELETE_REMOTE;
      if (abbrev(name, '--no-verify', 7)) return NO_VERIFY;
      if (
        ['--repo', '--push-option', '--receive-pack', '--exec'].includes(name) &&
        !t.includes('=')
      ) {
        k++;
      }
    } else if (!endOfOptions && t.startsWith('-') && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        if (t[j] === 'f') return FORCE;
        if (t[j] === 'd') return DELETE_REMOTE;
        if (t[j] === 'o') {
          if (j === t.length - 1) k++;
          break;
        }
      }
    } else {
      positional.push(w);
    }
  }
  const refspecs = positional.slice(1);
  const current = () => {
    const branch = ctx.getCurrentBranch(dir);
    if (!branch) throw new ParseError('the current branch could not be read');
    return branch;
  };
  if (refspecs.length === 0) return current() === 'main' ? PUSH_MAIN : null;
  for (const { text, dynamic } of refspecs) {
    if (text.startsWith('+')) return `${FORCE} (a +refspec force-pushes)`;
    if (text.startsWith(':')) return `${DELETE_REMOTE} (a :branch refspec deletes)`;
    let dst = text.includes(':') ? text.slice(text.lastIndexOf(':') + 1) : text;
    if (dynamic || dst === 'HEAD' || dst === '@') dst = current();
    if (dst.replace(/^refs\/heads\//, '') === 'main') return PUSH_MAIN;
  }
  return null;
}

function analyzeCommit(rest) {
  const takesValue = new Set([
    '--message',
    '--file',
    '--reuse-message',
    '--reedit-message',
    '--fixup',
    '--squash',
    '--author',
    '--date',
    '--template',
    '--cleanup',
    '--trailer',
    '--pathspec-from-file',
  ]);
  for (let k = 0; k < rest.length; k++) {
    const { text: t, dynamic } = rest[k];
    if (t === '--') break;
    if (t.startsWith('--')) {
      const name = t.split('=')[0];
      if (abbrev(name, '--no-verify', 7)) return NO_VERIFY;
      if (takesValue.has(name) && !t.includes('=')) k++;
      else if (dynamic && !t.includes('=')) return `this git commit ${RUNTIME}`;
    } else if (dynamic) {
      return `this git commit ${RUNTIME}`;
    } else if (t.startsWith('-') && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        const ch = t[j];
        if (ch === 'n') return NO_VERIFY;
        if ('mFCct'.includes(ch)) {
          if (j === t.length - 1) k++;
          break;
        }
        if ('Su'.includes(ch)) break;
      }
    }
  }
  return null;
}

function analyzeConfig(rest) {
  const valued = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment']);
  const readOnly =
    /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l|--unset|--unset-all|--edit|-e|--remove-section|--rename-section|--show-origin|--show-scope|--name-only)$/;
  let adds = false;
  const positional = [];
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k].text;
    if (readOnly.test(t)) return null;
    if (t === '--add' || t === '--replace-all') adds = true;
    else if (valued.has(t)) k++;
    else if (!t.startsWith('-')) positional.push(rest[k]);
  }
  let [key, ...values] = positional;
  if (
    key &&
    ['get', 'list', 'unset', 'edit', 'rename-section', 'remove-section'].includes(key.text)
  ) {
    return null;
  }
  if (key?.text === 'set') [key, ...values] = values;
  if (!key || (values.length === 0 && !adds)) return null;
  if (key.dynamic) return `this git config ${RUNTIME}`;
  return configKeyReason(key.text);
}

function analyzeGh(args) {
  const positionals = [];
  for (let k = 0; k < args.length && positionals.length < 2; k++) {
    const t = args[k].text;
    if (t === '-R' || t === '--repo') k++;
    else if (!t.startsWith('-')) positionals.push({ word: args[k], index: k });
  }
  const [group, sub] = positionals;
  if (!group) return null;
  if (group.word.dynamic) return `this gh command ${RUNTIME}`;
  if (group.word.text === 'api') return analyzeGhApi(args.slice(group.index + 1));
  if (group.word.text !== 'pr' || !sub) return null;
  if (sub.word.dynamic) return `this gh pr command ${RUNTIME}`;
  switch (sub.word.text) {
    case 'merge':
      return '`gh pr merge` is forbidden; only the owner merges';
    case 'ready':
      return '`gh pr ready` is forbidden; the owner changes a PR between draft and ready';
    case 'review':
      return approves(args.slice(sub.index + 1)) ? 'approving a pull request is forbidden' : null;
    default:
      return null;
  }
}

function approves(args) {
  return args.some(({ text: t }) => {
    if (t === '--approve') return true;
    if (t.startsWith('--approve=')) return !/=false$/i.test(t);
    if (!/^-[A-Za-z]+$/.test(t)) return false;
    for (const ch of t.slice(1)) {
      if (ch === 'a') return true;
      if ('bF'.includes(ch)) return false;
    }
    return false;
  });
}

const GH_API_VALUE_FLAGS = new Set([
  '-X',
  '--method',
  '-H',
  '--header',
  '-f',
  '--raw-field',
  '-F',
  '--field',
  '--input',
  '-q',
  '--jq',
  '-t',
  '--template',
  '--hostname',
  '-p',
  '--preview',
  '--cache',
]);
const GRAPHQL_FORBIDDEN =
  /mergePullRequest|enqueuePullRequest|markPullRequestReadyForReview|enablePullRequestAutoMerge|mergeBranch|deleteRef|updateRef|\bAPPROVE\b/;

function analyzeGhApi(args) {
  let method = null;
  let apiPath = null;
  let input = false;
  const fields = [];
  const record = (flag, value, dynamic) => {
    if (flag === '-X' || flag === '--method') method = value.toUpperCase();
    else if (['-f', '-F', '--field', '--raw-field'].includes(flag)) fields.push({ value, dynamic });
    else if (flag === '--input') input = true;
  };
  for (let k = 0; k < args.length; k++) {
    const { text: t, dynamic } = args[k];
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = eq === -1 ? t : t.slice(0, eq);
      if (GH_API_VALUE_FLAGS.has(name)) {
        const valueWord = eq === -1 ? args[++k] : args[k];
        const value = eq === -1 ? (valueWord?.text ?? '') : t.slice(eq + 1);
        record(name, value, Boolean(valueWord?.dynamic));
      }
    } else if (t.startsWith('-') && t.length > 1) {
      const flag = t.slice(0, 2);
      if (GH_API_VALUE_FLAGS.has(flag)) {
        const valueWord = t.length > 2 ? args[k] : args[++k];
        record(
          flag,
          t.length > 2 ? t.slice(2) : (valueWord?.text ?? ''),
          Boolean(valueWord?.dynamic),
        );
      }
    } else if (apiPath === null) {
      if (dynamic) return `this gh api call ${RUNTIME}`;
      apiPath = t;
    }
  }
  if (!apiPath) return null;
  const p = apiPath
    .split('?')[0]
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  if (p.endsWith('/merge') || p.endsWith('/merges')) {
    return 'merging through `gh api` is forbidden; only the owner merges';
  }
  if (p.endsWith('/ready_for_review')) return 'marking a PR ready through `gh api` is forbidden';
  if (/\/pulls\/[^/]+\/reviews(\/[^/]+\/events)?$/.test(p)) {
    if (input || fields.some((f) => f.dynamic)) return `this review call ${RUNTIME}`;
    if (fields.some((f) => /^event=approve$/i.test(f.value))) {
      return 'approving a pull request through `gh api` is forbidden';
    }
  }
  if (p.includes('/git/refs') && (method === 'DELETE' || method === 'PATCH')) {
    return 'deleting or rewriting a remote branch through `gh api` is forbidden';
  }
  if (p === 'graphql' || p.endsWith('/graphql')) {
    if (input || fields.some((f) => f.dynamic || /^[^=]+=@/.test(f.value))) {
      return `this gh api graphql call ${RUNTIME}`;
    }
    if (fields.some((f) => GRAPHQL_FORBIDDEN.test(f.value))) {
      return 'this GraphQL mutation (merge, ready for review, approve or ref change) is forbidden';
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------

function inspect(text, shell, ctx) {
  const commands = new Parser(text, shell).parse();
  for (const words of commands) {
    const reason = analyzeCommand(words, ctx);
    if (reason) return reason;
  }
  return null;
}

/**
 * Checks one command line.
 * @param {string} command
 * @param {{ shell?: 'bash' | 'powershell', getCurrentBranch?: (dir: string | null) => string | null }} [options]
 * @returns {{ allowed: true } | { allowed: false, reason: string }}
 */
export function checkCommand(command, { shell = 'bash', getCurrentBranch = () => null } = {}) {
  let depth = 0;
  const ctx = {
    top: command,
    getCurrentBranch,
    nested(text, innerShell) {
      if (depth >= MAX_DEPTH) {
        return mentionsGitOrGh(text) ? 'commands nested this deeply cannot be checked' : null;
      }
      depth++;
      try {
        return inspect(text, innerShell, ctx);
      } finally {
        depth--;
      }
    },
    /** A script passed as arguments (eval, bash -c, iex): fail closed when built at run time. */
    nestedWords(words, innerShell) {
      if (words.some((w) => w.dynamic)) return `a script that ${RUNTIME}`;
      return ctx.nested(joinText(words), innerShell);
    },
  };
  try {
    const reason = inspect(command, shell, ctx);
    return reason ? { allowed: false, reason } : { allowed: true };
  } catch (error) {
    if (!mentionsGitOrGh(command)) return { allowed: true };
    return {
      allowed: false,
      reason: `a command that runs git or gh could not be checked (${error.message}); write it as a plain command`,
    };
  }
}

function gitCurrentBranch(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'branch', '--show-current'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/** Git Bash writes C:\x as /c/x; Node on Windows needs the drive form. */
function toNativePath(dir) {
  const drive = process.platform === 'win32' && /^\/([a-zA-Z])(\/|$)(.*)$/.exec(dir);
  return drive ? `${drive[1]}:/${drive[3]}` : dir;
}

/**
 * Runs the hook on a raw stdin payload.
 * @returns {{ exitCode: 0 | 2, stderr: string }}
 */
export function runHook(stdinText, { currentBranch = gitCurrentBranch } = {}) {
  let payload;
  try {
    payload = JSON.parse(stdinText);
  } catch {
    return { exitCode: 0, stderr: 'agent-guard: could not parse the hook payload; allowing.\n' };
  }
  const command = payload?.tool_input?.command;
  if (typeof command !== 'string') {
    return { exitCode: 0, stderr: 'agent-guard: the hook payload has no command; allowing.\n' };
  }
  const cwd = typeof payload.cwd === 'string' ? payload.cwd : process.cwd();
  const cache = new Map();
  const result = checkCommand(command, {
    shell: payload.tool_name === 'PowerShell' ? 'powershell' : 'bash',
    getCurrentBranch(dir) {
      const target = dir ? path.resolve(cwd, toNativePath(dir)) : cwd;
      if (!cache.has(target)) cache.set(target, currentBranch(target));
      return cache.get(target);
    },
  });
  if (result.allowed) return { exitCode: 0, stderr: '' };
  return {
    exitCode: 2,
    stderr:
      `agent-guard blocked this command: ${result.reason}.\n` +
      'See AGENTS.md (Git, Hard rules). Do not work around this; stop and ask the owner.\n',
  };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    input += chunk;
  });
  process.stdin.on('end', () => {
    const { exitCode, stderr } = runHook(input);
    if (stderr) process.stderr.write(stderr);
    process.exit(exitCode);
  });
}
