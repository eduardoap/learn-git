// Comandos que só mexem no repositório local.

import {
  decorations,
  gitDate,
  leftBehind,
  logFull,
  logGraph,
  logLine,
  logOrder,
  person,
  trackingLines,
  unifiedDiff,
} from '../format';
import { getCommit, isAncestor, reachable, short, subject } from '../graph';
import {
  GitError,
  advanceHead,
  assertCanSwitch,
  clearOperation,
  currentBranch,
  hardReset,
  headHash,
  headTree,
  heads,
  moveSnapshot,
  oneline,
  requireHead,
  resolveRev,
  setHead,
  shortRef,
  tryResolve,
  updateRef,
  workStatus,
} from '../repo';
import { diffstat } from '../text';
import type { Hash, Repo, Tree } from '../types';
import type { GitCommand, GitCtx } from './context';
import { createCommit, parseArgs } from './context';

// ---------------------------------------------------------------- helpers

/** Caminhos que casam com um pathspec simples: arquivo exato, pasta/ ou "." */
export function matchPaths(candidates: Iterable<string>, spec: string): string[] {
  const all = [...new Set(candidates)];
  if (spec === '.' || spec === ':/' || spec === '*') return all;
  const dir = spec.endsWith('/') ? spec : `${spec}/`;
  return all.filter((p) => p === spec || p.startsWith(dir));
}

function branchLabel(repo: Repo) {
  return currentBranch(repo) ?? 'detached HEAD';
}

export function assertNoConflicts(repo: Repo) {
  if (repo.conflicts.size) {
    throw new GitError(
      'error: you need to resolve your current index first\n' +
        [...repo.conflicts.keys()].map((p) => `${p}: needs merge`).join('\n'),
      1,
    );
  }
}

// ---------------------------------------------------------------- init

export const init: GitCommand = (ctx) => {
  ctx.out.push(`Initialized empty Git repository in /home/${ctx.user.id}/site/.git/`);
};

// ---------------------------------------------------------------- status

export const status: GitCommand = (ctx, args) => {
  const a = parseArgs('status', args, { flags: { short: 's', branch: 'b' } });
  const repo = ctx.repo;
  const s = workStatus(repo);

  if (a.flags.has('short')) {
    if (a.flags.has('branch')) ctx.out.push(`## ${currentBranch(repo) ?? 'HEAD (no branch)'}`);
    for (const u of s.unmerged)
      ctx.out.push(
        `${u.kind === 'both added' ? 'AA' : u.kind === 'both modified' ? 'UU' : u.kind === 'deleted by them' ? 'UD' : 'DU'} ${u.path}`,
      );
    const paths = new Set([...s.staged.map((x) => x.path), ...s.unstaged.map((x) => x.path)]);
    for (const p of [...paths].sort()) {
      const st = s.staged.find((x) => x.path === p);
      const un = s.unstaged.find((x) => x.path === p);
      const x = st ? (st.kind === 'new file' ? 'A' : st.kind === 'deleted' ? 'D' : 'M') : ' ';
      const y = un ? (un.kind === 'deleted' ? 'D' : 'M') : ' ';
      ctx.out.push(`${x}${y} ${p}`);
    }
    for (const p of s.untracked) ctx.out.push(`?? ${p}`);
    return;
  }

  const op = repo.op;
  if (op?.kind === 'rebase') {
    ctx.out.push(`interactive rebase in progress; onto ${short(op.onto)}`);
    if (op.current) {
      ctx.out.push(
        `Last command done (${op.done} command${op.done === 1 ? '' : 's'} done):`,
        `   pick ${oneline(repo, op.current)}`,
      );
    }
    ctx.out.push(
      op.todo.length ? `Next commands to do (${op.todo.length} remaining):` : 'No commands remaining.',
    );
    for (const h of op.todo.slice(0, 2)) ctx.out.push(`   pick ${oneline(repo, h)}`);
    const name = op.headName ? shortRef(op.headName) : 'HEAD';
    if (repo.conflicts.size) {
      ctx.out.push(
        `You are currently rebasing branch '${name}' on '${short(op.onto)}'.`,
        '  (fix conflicts and then run "git rebase --continue")',
        '  (use "git rebase --skip" to skip this patch)',
        '  (use "git rebase --abort" to check out the original branch)',
      );
    } else {
      ctx.out.push(
        `You are currently rebasing branch '${name}' on '${short(op.onto)}'.`,
        '  (all conflicts fixed: run "git rebase --continue")',
      );
    }
  } else if (repo.head.kind === 'branch') {
    ctx.out.push(`On branch ${currentBranch(repo)}`);
    const tracking = trackingLines(repo, currentBranch(repo)!);
    ctx.out.push(...tracking);
    if (!headHash(repo)) ctx.out.push('', 'No commits yet');
  } else {
    ctx.out.push(`HEAD detached at ${short(repo.head.hash)}`);
  }

  if (op?.kind === 'merge') {
    ctx.out.push('');
    if (repo.conflicts.size) {
      ctx.out.push(
        'You have unmerged paths.',
        '  (fix conflicts and run "git commit")',
        '  (use "git merge --abort" to abort the merge)',
      );
    } else {
      ctx.out.push(
        'All conflicts fixed but you are still merging.',
        '  (use "git commit" to conclude merge)',
      );
    }
  }
  if (op?.kind === 'cherry-pick') {
    ctx.out.push('', `You are currently cherry-picking commit ${short(op.commit)}.`);
    ctx.out.push(
      repo.conflicts.size
        ? '  (fix conflicts and run "git cherry-pick --continue")'
        : '  (all conflicts fixed: run "git cherry-pick --continue")',
      '  (use "git cherry-pick --skip" to skip this patch)',
      '  (use "git cherry-pick --abort" to cancel the cherry-pick operation)',
    );
  }

  const section = (title: string, hints: string[], rows: string[]) => {
    if (!rows.length) return;
    ctx.out.push('', title, ...hints.map((h) => `  ${h}`), ...rows.map((r) => `\t${r}`));
  };
  section(
    'Changes to be committed:',
    ['(use "git restore --staged <file>..." to unstage)'],
    s.staged.map((x) => `${(x.kind + ':').padEnd(12)}${x.path}`),
  );
  section(
    'Unmerged paths:',
    ['(use "git add <file>..." to mark resolution)'],
    s.unmerged.map((x) => `${(x.kind + ':').padEnd(17)}${x.path}`),
  );
  section(
    'Changes not staged for commit:',
    [
      '(use "git add <file>..." to update what will be committed)',
      '(use "git restore <file>..." to discard changes in working directory)',
    ],
    s.unstaged.map((x) => `${(x.kind + ':').padEnd(12)}${x.path}`),
  );
  section(
    'Untracked files:',
    ['(use "git add <file>..." to include in what will be committed)'],
    s.untracked,
  );

  if (!s.staged.length && !s.unmerged.length) {
    ctx.out.push('');
    if (s.unstaged.length) ctx.out.push('no changes added to commit (use "git add" and/or "git commit -a")');
    else if (s.untracked.length)
      ctx.out.push('nothing added to commit but untracked files present (use "git add" to track)');
    else if (op?.kind !== 'merge') ctx.out.push('nothing to commit, working tree clean');
  }
};

// ---------------------------------------------------------------- add / rm

export const add: GitCommand = (ctx, args) => {
  const a = parseArgs('add', args, { flags: { all: 'A', update: 'u' } });
  const repo = ctx.repo;
  const specs = [...a.positional, ...a.paths];
  if (a.flags.has('all') && !specs.length) specs.push('.');
  if (!specs.length) {
    ctx.out.push('Nothing specified, nothing added.', "hint: Maybe you wanted to say 'git add .'?");
    return;
  }
  const candidates = [...Object.keys(repo.worktree), ...Object.keys(repo.index), ...repo.conflicts.keys()];
  for (const spec of specs) {
    let matched = matchPaths(candidates, spec);
    if (a.flags.has('update'))
      matched = matched.filter((p) => repo.index[p] !== undefined || repo.conflicts.has(p));
    if (!matched.length) throw new GitError(`fatal: pathspec '${spec}' did not match any files`);
    for (const p of matched) {
      const content = repo.worktree[p];
      if (content === undefined) delete repo.index[p];
      else repo.index[p] = content;
      repo.conflicts.delete(p);
    }
  }
};

export const rm: GitCommand = (ctx, args) => {
  const a = parseArgs('rm', args, { flags: { cached: '', force: 'f', recursive: 'r' } });
  const repo = ctx.repo;
  for (const spec of [...a.positional, ...a.paths]) {
    const matched = matchPaths(Object.keys(repo.index), spec);
    if (!matched.length) throw new GitError(`fatal: pathspec '${spec}' did not match any files`);
    for (const p of matched) {
      delete repo.index[p];
      if (!a.flags.has('cached')) delete repo.worktree[p];
      repo.conflicts.delete(p);
      ctx.out.push(`rm '${p}'`);
    }
  }
};

// ---------------------------------------------------------------- commit

export const commit: GitCommand = (ctx, args) => {
  const a = parseArgs('commit', args, {
    flags: { all: 'a', amend: '', 'no-edit': '', 'allow-empty': '', quiet: 'q' },
    options: { message: 'm' },
  });
  const repo = ctx.repo;
  const messages = a.options.get('message') ?? [];
  const op = repo.op;

  if (repo.conflicts.size) {
    throw new GitError(
      'error: Committing is not possible because you have unmerged files.\n' +
        "hint: Fix them up in the work tree, and then use 'git add/rm <file>'\n" +
        'hint: as appropriate to mark resolution and make a commit.\n' +
        'fatal: Exiting because of an unresolved conflict.',
    );
  }

  if (a.flags.has('all')) {
    for (const p of Object.keys(repo.index)) {
      const w = repo.worktree[p];
      if (w === undefined) delete repo.index[p];
      else repo.index[p] = w;
    }
  }

  const parentHash = headHash(repo);
  const amend = a.flags.has('amend');
  if (amend && !parentHash) throw new GitError('fatal: You have nothing to amend.');
  const old = amend ? getCommit(repo, parentHash!) : null;
  const parents = amend ? [...old!.parents] : parentHash ? [parentHash] : [];
  if (op?.kind === 'merge') parents.push(op.mergeHead);
  const tree: Tree = { ...repo.index };
  const base = parentHash ? getCommit(repo, parentHash).tree : {};

  const noChanges =
    JSON.stringify(sorted(tree)) ===
    JSON.stringify(sorted(amend ? (old!.parents[0] ? getCommit(repo, old!.parents[0]).tree : {}) : base));
  if (noChanges && !amend && op?.kind !== 'merge' && !a.flags.has('allow-empty')) {
    const s = workStatus(repo);
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'nothing-to-commit' });
    const lines = [`On branch ${branchLabel(repo)}`];
    if (s.unstaged.length) {
      lines.push('Changes not staged for commit:');
      for (const x of s.unstaged) lines.push(`\t${(x.kind + ':').padEnd(12)}${x.path}`);
      lines.push('', 'no changes added to commit (use "git add" and/or "git commit -a")');
    } else if (s.untracked.length) {
      lines.push(
        'Untracked files:',
        ...s.untracked.map((p) => `\t${p}`),
        '',
        'nothing added to commit but untracked files present (use "git add" to track)',
      );
    } else lines.push('nothing to commit, working tree clean');
    throw new GitError(lines.join('\n'), 1);
  }

  let message = messages.join('\n\n');
  let author = undefined;
  if (!message && op?.kind === 'merge') message = op.message;
  if (!message && op?.kind === 'cherry-pick') {
    const picked = getCommit(repo, op.commit);
    message = picked.message;
    author = picked.author;
  }
  if (!message && op?.kind === 'rebase' && op.current) {
    const picked = getCommit(repo, op.current);
    message = picked.message;
    author = picked.author;
  }
  if (amend) {
    if (!message) message = old!.message;
    author = old!.author;
  }
  if (!message) {
    throw new GitError(
      'hint: o simulador não abre editor de texto: passe a mensagem com -m "..."\nAborting commit due to empty commit message.',
      1,
    );
  }

  const via = amend
    ? 'amend'
    : op?.kind === 'merge'
      ? 'merge'
      : op?.kind === 'cherry-pick'
        ? 'cherry-pick'
        : 'commit';
  const c = createCommit(
    ctx,
    { tree, parents, message, ...(author ? { author } : {}) },
    via,
    amend ? old!.hash : undefined,
  );
  const kind = amend
    ? 'commit (amend)'
    : op?.kind === 'merge'
      ? 'commit (merge)'
      : !parentHash
        ? 'commit (initial)'
        : 'commit';
  advanceHead(ctx, c.hash, `${kind}: ${subject(c)}`);

  if (op?.kind === 'merge' || op?.kind === 'cherry-pick') {
    clearOperation(repo);
    ctx.events.push({ type: 'op-finished', repo: repo.id, op: op.kind });
  }

  if (a.flags.has('quiet')) return;
  const root = parents.length === 0 ? '(root-commit) ' : '';
  ctx.out.push(`[${branchLabel(repo)} ${root}${short(c.hash)}] ${subject(c)}`);
  if (amend || author) ctx.out.push(` Date: ${gitDate(c.author.time)}`);
  const parentTree = c.parents[0] ? getCommit(repo, c.parents[0]).tree : {};
  ctx.out.push(...diffstat(parentTree, c.tree, { perFile: false }));
};

const sorted = (t: Tree) => Object.fromEntries(Object.entries(t).sort(([x], [y]) => x.localeCompare(y)));

// ---------------------------------------------------------------- log / show / reflog

export const log: GitCommand = (ctx, args) => {
  const a = parseArgs('log', args, {
    flags: { oneline: '', all: '', graph: '', decorate: '' },
    options: { 'max-count': 'n' },
  });
  const repo = ctx.repo;
  let max = Number(a.opt('max-count') ?? Infinity);
  const numeric = args.find((x) => /^-\d+$/.test(x));
  if (numeric) max = Number(numeric.slice(1));
  const starts: Hash[] = [];
  if (a.flags.has('all')) {
    starts.push(...repo.refs.values());
    const h = headHash(repo);
    if (h) starts.push(h);
  }
  for (const spec of a.positional.filter((x) => !/^-\d+$/.test(x))) starts.push(resolveRev(repo, spec));
  if (!starts.length) {
    const h = headHash(repo);
    if (!h)
      throw new GitError(`fatal: your current branch '${currentBranch(repo)}' does not have any commits yet`);
    starts.push(h);
  }
  const order = logOrder(repo, starts).slice(0, max);
  if (a.flags.has('graph')) {
    const fmt = a.flags.has('oneline') ? (h: Hash) => logLine(repo, h) : (h: Hash) => logLine(repo, h);
    ctx.out.push(...logGraph(repo, order, fmt));
  } else if (a.flags.has('oneline')) {
    for (const h of order) ctx.out.push(logLine(repo, h));
  } else {
    order.forEach((h, i) => {
      if (i) ctx.out.push('');
      ctx.out.push(...logFull(repo, h));
    });
  }
};

export const show: GitCommand = (ctx, args) => {
  const a = parseArgs('show', args, { flags: { stat: '' } });
  const repo = ctx.repo;
  const spec = a.positional[0] ?? 'HEAD';
  const colon = spec.indexOf(':');
  if (colon >= 0) {
    const tree = getCommit(repo, resolveRev(repo, spec.slice(0, colon) || 'HEAD')).tree;
    const path = spec.slice(colon + 1);
    const content = tree[path];
    if (content === undefined)
      throw new GitError(`fatal: path '${path}' does not exist in '${spec.slice(0, colon)}'`);
    ctx.out.push(...content.replace(/\n$/, '').split('\n'));
    return;
  }
  const hash = resolveRev(repo, spec);
  const c = getCommit(repo, hash);
  ctx.out.push(...logFull(repo, hash), '');
  const parentTree = c.parents[0] ? getCommit(repo, c.parents[0]).tree : {};
  if (c.parents.length > 1) return;
  if (a.flags.has('stat')) {
    ctx.out.push(...diffstat(parentTree, c.tree, { perFile: true }));
    return;
  }
  for (const p of [...new Set([...Object.keys(parentTree), ...Object.keys(c.tree)])].sort()) {
    ctx.out.push(...unifiedDiff(p, parentTree[p], c.tree[p]));
  }
};

export const reflog: GitCommand = (ctx, args) => {
  const pos = args.filter((x) => x !== 'show');
  const who = pos[0] ?? 'HEAD';
  const key = who === 'HEAD' ? 'HEAD' : who.startsWith('refs/') ? who : heads(who);
  const entries = ctx.repo.reflogs.get(key);
  if (!entries) {
    if (who !== 'HEAD' && !ctx.repo.refs.has(key))
      throw new GitError(
        `fatal: ambiguous argument '${who}': unknown revision or path not in the working tree.`,
      );
    return;
  }
  const label = who === 'HEAD' ? 'HEAD' : shortRef(key);
  [...entries].reverse().forEach((e, i) => ctx.out.push(`${short(e.new)} ${label}@{${i}}: ${e.message}`));
};

export const catFile: GitCommand = (ctx, args) => {
  const a = parseArgs('cat-file', args, { flags: { p: '', t: '' } });
  const flags = args.filter((x) => x.startsWith('-'));
  const spec = a.positional[0];
  if (!spec) throw new GitError('usage: git cat-file (-t | -p) <object>', 129);
  const c = getCommit(ctx.repo, resolveRev(ctx.repo, spec));
  if (flags.includes('-t')) {
    ctx.out.push('commit');
    return;
  }
  ctx.out.push(`tree ${c.treeHash}`);
  for (const p of c.parents) ctx.out.push(`parent ${p}`);
  ctx.out.push(
    `author ${person(c.author)} ${c.author.time} -0300`,
    `committer ${person(c.committer)} ${c.committer.time} -0300`,
    '',
    ...c.message.split('\n'),
  );
};

export const revParse: GitCommand = (ctx, args) => {
  const isShort = args.includes('--short');
  const abbrev = args.includes('--abbrev-ref');
  for (const spec of args.filter((x) => !x.startsWith('--'))) {
    if (abbrev) {
      ctx.out.push(spec === 'HEAD' ? (currentBranch(ctx.repo) ?? 'HEAD') : spec);
      continue;
    }
    const h = resolveRev(ctx.repo, spec);
    ctx.out.push(isShort ? short(h) : h);
  }
};

export const diff: GitCommand = (ctx, args) => {
  const a = parseArgs('diff', args, { flags: { staged: '', cached: '', stat: '' } });
  const repo = ctx.repo;
  let from: Tree;
  let to: Tree;
  if (a.positional.length === 2) {
    from = getCommit(repo, resolveRev(repo, a.positional[0]!)).tree;
    to = getCommit(repo, resolveRev(repo, a.positional[1]!)).tree;
  } else if (a.positional.length === 1 && a.positional[0]!.includes('..')) {
    const [x, y] = a.positional[0]!.split(/\.{2,3}/) as [string, string];
    from = getCommit(repo, resolveRev(repo, x || 'HEAD')).tree;
    to = getCommit(repo, resolveRev(repo, y || 'HEAD')).tree;
  } else if (a.positional.length === 1) {
    from = getCommit(repo, resolveRev(repo, a.positional[0]!)).tree;
    to = repo.worktree;
  } else if (a.flags.has('staged') || a.flags.has('cached')) {
    from = headTree(repo);
    to = repo.index;
  } else {
    // cópia de trabalho contra o index; arquivos não rastreados ficam de fora
    const base: Record<string, string> = { ...repo.index };
    for (const p of repo.conflicts.keys()) base[p] = repo.conflicts.get(p)!.ours ?? '';
    from = base;
    to = Object.fromEntries(
      Object.entries(repo.worktree).filter(([p]) => repo.index[p] !== undefined || repo.conflicts.has(p)),
    );
  }
  if (a.flags.has('stat')) {
    ctx.out.push(...diffstat(from, to, { perFile: true }));
    return;
  }
  const paths = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort();
  const filter = a.paths.length ? (p: string) => a.paths.some((s) => matchPaths([p], s).length) : () => true;
  for (const p of paths.filter(filter)) ctx.out.push(...unifiedDiff(p, from[p], to[p]));
};

// ---------------------------------------------------------------- branch

export const branch: GitCommand = (ctx, args) => {
  const a = parseArgs('branch', args, {
    flags: {
      delete: 'd',
      D: 'D',
      all: 'a',
      remotes: 'r',
      verbose: 'v',
      force: 'f',
      move: 'm',
      'unset-upstream': '',
      'show-current': '',
    },
    options: { 'set-upstream-to': 'u' },
  });
  const repo = ctx.repo;
  const vv = args.includes('-vv');
  if (vv) a.flags.add('verbose');

  if (a.flags.has('show-current')) {
    const b = currentBranch(repo);
    if (b) ctx.out.push(b);
    return;
  }

  const upstreamTo = a.opt('set-upstream-to');
  if (upstreamTo) {
    const name = a.positional[0] ?? currentBranch(repo);
    if (!name)
      throw new GitError('fatal: could not set upstream of HEAD when it does not point to any branch.');
    const [remote, ...rest] = upstreamTo.split('/');
    const remoteBranch = rest.join('/');
    if (!remote || !repo.refs.has(`refs/remotes/${upstreamTo}`)) {
      throw new GitError(`error: the requested upstream branch '${upstreamTo}' does not exist`);
    }
    repo.upstreams.set(name, { remote, merge: heads(remoteBranch) });
    ctx.out.push(`branch '${name}' set up to track '${upstreamTo}'.`);
    return;
  }
  if (a.flags.has('unset-upstream')) {
    repo.upstreams.delete(a.positional[0] ?? currentBranch(repo) ?? '');
    return;
  }

  if (a.flags.has('delete') || a.flags.has('D')) {
    const force = a.flags.has('D') || a.flags.has('force');
    for (const name of a.positional) {
      if (a.flags.has('remotes')) {
        const ref = `refs/remotes/${name}`;
        const h = repo.refs.get(ref);
        if (!h) throw new GitError(`error: remote-tracking branch '${name}' not found`, 1);
        updateRef(ctx, ref, null, 'branch: deleted');
        ctx.out.push(`Deleted remote-tracking branch ${name} (was ${short(h)}).`);
        continue;
      }
      const ref = heads(name);
      const h = repo.refs.get(ref);
      if (!h) throw new GitError(`error: branch '${name}' not found`, 1);
      if (repo.head.kind === 'branch' && repo.head.ref === ref) {
        throw new GitError(
          `error: cannot delete branch '${name}' used by worktree at '/home/${ctx.user.id}/site'`,
          1,
        );
      }
      if (!force) {
        const up = repo.upstreams.get(name);
        const upHash = up ? repo.refs.get(`refs/remotes/${up.remote}/${shortRef(up.merge)}`) : undefined;
        const target = upHash ?? headHash(repo);
        if (!target || !isAncestor(repo, h, target)) {
          ctx.events.push({ type: 'refused', repo: repo.id, code: 'branch-not-merged' });
          throw new GitError(
            `error: the branch '${name}' is not fully merged\nhint: If you are sure you want to delete it, run 'git branch -D ${name}'`,
            1,
          );
        }
      }
      updateRef(ctx, ref, null, 'branch: deleted');
      repo.upstreams.delete(name);
      ctx.out.push(`Deleted branch ${name} (was ${short(h)}).`);
    }
    return;
  }

  if (a.flags.has('move')) {
    const [x, y] = a.positional;
    const from = y ? x! : currentBranch(repo);
    const to = y ?? x;
    if (!from || !to) throw new GitError('fatal: branch name required');
    const h = repo.refs.get(heads(from));
    if (!h) throw new GitError(`error: refname refs/heads/${from} not found`);
    if (repo.refs.has(heads(to)) && !a.flags.has('force'))
      throw new GitError(`fatal: a branch named '${to}' already exists`);
    repo.refs.delete(heads(from));
    updateRef(ctx, heads(to), h, `Branch: renamed refs/heads/${from} to refs/heads/${to}`);
    if (repo.head.kind === 'branch' && repo.head.ref === heads(from))
      repo.head = { kind: 'branch', ref: heads(to) };
    const up = repo.upstreams.get(from);
    if (up) {
      repo.upstreams.delete(from);
      repo.upstreams.set(to, up);
    }
    return;
  }

  if (a.positional.length) {
    const [name, start] = a.positional as [string, string | undefined];
    if (!/^[\w./-]+$/.test(name) || name.startsWith('-'))
      throw new GitError(`fatal: '${name}' is not a valid branch name`);
    if (repo.refs.has(heads(name)) && !a.flags.has('force'))
      throw new GitError(`fatal: a branch named '${name}' already exists`);
    const h = start ? resolveRev(repo, start) : requireHead(repo);
    updateRef(ctx, heads(name), h, `branch: Created from ${start ?? 'HEAD'}`);
    if (start && repo.refs.has(`refs/remotes/${start}`)) {
      const [remote, ...rest] = start.split('/');
      repo.upstreams.set(name, { remote: remote!, merge: heads(rest.join('/')) });
      ctx.out.push(`branch '${name}' set up to track '${start}'.`);
    }
    return;
  }

  // listagem
  const lines: string[] = [];
  const head = repo.head;
  const showLocal = !a.flags.has('remotes');
  const showRemote = a.flags.has('remotes') || a.flags.has('all');
  const verbose = a.flags.has('verbose');
  const locals = [...repo.refs.keys()].filter((r) => r.startsWith('refs/heads/')).sort();
  const width = Math.max(0, ...locals.map((r) => shortRef(r).length));
  if (showLocal && head.kind === 'detached') {
    const op = repo.op;
    const label =
      op?.kind === 'rebase' && op.headName
        ? `(no branch, rebasing ${shortRef(op.headName)})`
        : `(HEAD detached at ${short(head.hash)})`;
    lines.push(`* ${label}${verbose ? ' ' + oneline(repo, head.hash) : ''}`);
  }
  if (showLocal) {
    for (const ref of locals) {
      const name = shortRef(ref);
      const mark = head.kind === 'branch' && head.ref === ref ? '*' : ' ';
      let line = `${mark} ${verbose ? name.padEnd(width) : name}`;
      if (verbose) {
        const h = repo.refs.get(ref)!;
        const up = repo.upstreams.get(name);
        let upInfo = '';
        if (vv && up) {
          const remoteName = `${up.remote}/${shortRef(up.merge)}`;
          const t = trackingLines(repo, name)[0] ?? '';
          const ahead = /ahead of .* by (\d+)/.exec(t)?.[1];
          const behind = /behind .* by (\d+)/.exec(t)?.[1];
          const div = /have (\d+) and (\d+) different/.exec(trackingLines(repo, name)[1] ?? '');
          const info = div
            ? `: ahead ${div[1]}, behind ${div[2]}`
            : ahead
              ? `: ahead ${ahead}`
              : behind
                ? `: behind ${behind}`
                : '';
          upInfo = ` [${remoteName}${info}]`;
        }
        line += ` ${short(h)}${upInfo} ${subject(getCommit(repo, h))}`;
      }
      lines.push(line);
    }
  }
  if (showRemote) {
    for (const ref of [...repo.refs.keys()].filter((r) => r.startsWith('refs/remotes/')).sort()) {
      const name = a.flags.has('all') ? `remotes/${shortRef(ref)}` : shortRef(ref);
      lines.push(`  ${name}${verbose ? ' ' + oneline(repo, repo.refs.get(ref)!) : ''}`);
    }
  }
  ctx.out.push(...lines);
};

// ---------------------------------------------------------------- switch / checkout

function switchToBranch(
  ctx: GitCtx,
  name: string,
  opts: { create?: boolean; force?: boolean; start?: string; verb: string },
) {
  const repo = ctx.repo;
  assertNoConflicts(repo);
  const ref = heads(name);
  const fromLabel = currentBranch(repo) ?? (headHash(repo) ? short(headHash(repo)!) : 'main');
  const fromTree = headTree(repo);
  const leaving = repo.head.kind === 'detached' ? repo.head.hash : null;
  let tracking: string | null = null;

  if (opts.create) {
    if (repo.refs.has(ref) && !opts.force)
      throw new GitError(`fatal: a branch named '${name}' already exists`);
    const start = opts.start ? resolveRev(repo, opts.start) : requireHead(repo);
    assertCanSwitch(repo, fromTree, getCommit(repo, start).tree, 'checkout');
    updateRef(ctx, ref, start, `branch: Created from ${opts.start ?? 'HEAD'}`);
    if (opts.start && repo.refs.has(`refs/remotes/${opts.start}`)) {
      const [remote, ...rest] = opts.start.split('/');
      repo.upstreams.set(name, { remote: remote!, merge: heads(rest.join('/')) });
      tracking = opts.start;
    }
  } else if (!repo.refs.has(ref)) {
    // DWIM: `git switch feat` cria a branch local a partir de origin/feat
    const remoteRefs = [...repo.refs.keys()].filter(
      (r) => r.startsWith('refs/remotes/') && r.endsWith(`/${name}`),
    );
    if (remoteRefs.length !== 1) {
      throw new GitError(
        opts.verb === 'switch'
          ? `fatal: invalid reference: ${name}`
          : `error: pathspec '${name}' did not match any file(s) known to git`,
        opts.verb === 'switch' ? 128 : 1,
      );
    }
    const remoteRef = remoteRefs[0]!;
    const start = repo.refs.get(remoteRef)!;
    assertCanSwitch(repo, fromTree, getCommit(repo, start).tree, 'checkout');
    updateRef(ctx, ref, start, `branch: Created from ${shortRef(remoteRef)}`);
    const remote = remoteRef.split('/')[2]!;
    repo.upstreams.set(name, { remote, merge: heads(name) });
    tracking = shortRef(remoteRef);
    opts.create = true;
  } else if (repo.head.kind === 'branch' && repo.head.ref === ref) {
    ctx.out.push(`Already on '${name}'`, ...trackingLines(repo, name));
    return;
  }

  const target = repo.refs.get(ref)!;
  const toTree = getCommit(repo, target).tree;
  assertCanSwitch(repo, fromTree, toTree, 'checkout');
  moveSnapshot(repo, fromTree, toTree);
  setHead(ctx, { kind: 'branch', ref }, `checkout: moving from ${fromLabel} to ${name}`);

  if (leaving) {
    const lost = leftBehind(repo, leaving, reachable(repo));
    if (lost.length) {
      const n = lost.length;
      ctx.out.push(
        `Warning: you are leaving ${n} commit${n === 1 ? '' : 's'} behind, not connected to`,
        'any of your branches:',
        '',
        ...lost.slice(0, 4).map((h) => `  ${oneline(repo, h)}`),
        ...(n > 4 ? [` ... and ${n - 4} more.`] : []),
        '',
        'If you want to keep it by creating a new branch, this may be a good time',
        'to do so with:',
        '',
        ` git branch <new-branch-name> ${short(leaving)}`,
        '',
      );
    }
  }
  if (tracking) ctx.out.push(`branch '${name}' set up to track '${tracking}'.`);
  ctx.out.push(opts.create ? `Switched to a new branch '${name}'` : `Switched to branch '${name}'`);
  if (!opts.create || tracking) ctx.out.push(...trackingLines(repo, name));
}

function detachAt(ctx: GitCtx, spec: string) {
  const repo = ctx.repo;
  assertNoConflicts(repo);
  const target = resolveRev(repo, spec);
  const fromTree = headTree(repo);
  const toTree = getCommit(repo, target).tree;
  assertCanSwitch(repo, fromTree, toTree, 'checkout');
  const fromLabel = currentBranch(repo) ?? short(headHash(repo) ?? target);
  moveSnapshot(repo, fromTree, toTree);
  const wasDetached = repo.head.kind === 'detached';
  setHead(ctx, { kind: 'detached', hash: target }, `checkout: moving from ${fromLabel} to ${spec}`);
  if (wasDetached) {
    ctx.out.push(`HEAD is now at ${oneline(repo, target)}`);
    return;
  }
  ctx.out.push(
    `Note: switching to '${spec}'.`,
    '',
    "You are in 'detached HEAD' state. You can look around, make experimental",
    'changes and commit them, and you can discard any commits you make in this',
    'state without impacting any branches by switching back to a branch.',
    '',
    'If you want to create a new branch to retain commits you create, you may',
    'do so (now or later) by using -c with the switch command. Example:',
    '',
    '  git switch -c <new-branch-name>',
    '',
    'Or undo this operation with:',
    '',
    '  git switch -',
    '',
    'Turn off this advice by setting config variable advice.detachedHead to false',
    '',
    `HEAD is now at ${oneline(repo, target)}`,
  );
}

function previousBranch(repo: Repo): string {
  const log = repo.reflogs.get('HEAD') ?? [];
  for (let i = log.length - 1; i >= 0; i--) {
    const m = /^checkout: moving from (\S+) to /.exec(log[i]!.message);
    if (m) return m[1]!;
  }
  throw new GitError('fatal: invalid reference: @{-1}');
}

export const switchCmd: GitCommand = (ctx, args) => {
  const a = parseArgs('switch', args, {
    flags: { detach: 'd', force: 'f' },
    options: { create: 'c', 'force-create': 'C' },
  });
  const create = a.opt('create') ?? a.opt('force-create');
  if (create) {
    switchToBranch(ctx, create, {
      create: true,
      force: !!a.opt('force-create'),
      start: a.positional[0],
      verb: 'switch',
    });
    return;
  }
  let target = a.positional[0];
  if (!target) throw new GitError('fatal: missing branch or commit argument', 128);
  if (target === '-') target = previousBranch(ctx.repo);
  if (a.flags.has('detach')) {
    detachAt(ctx, target);
    return;
  }
  if (
    !ctx.repo.refs.has(heads(target)) &&
    tryResolve(ctx.repo, target) &&
    !hasRemoteBranch(ctx.repo, target)
  ) {
    throw new GitError(
      `fatal: a branch is expected, got commit '${target}'\nhint: If you want to detach HEAD at the commit, try again with the --detach option.`,
    );
  }
  if (
    !ctx.repo.refs.has(heads(target)) &&
    tryResolve(ctx.repo, target) &&
    /^(\w+)\//.test(target) &&
    ctx.repo.refs.has(`refs/remotes/${target}`)
  ) {
    throw new GitError(
      `fatal: a branch is expected, got remote branch '${target}'\nhint: If you want to detach HEAD at the commit, try again with the --detach option.`,
    );
  }
  switchToBranch(ctx, target, { verb: 'switch' });
};

const hasRemoteBranch = (repo: Repo, name: string) =>
  [...repo.refs.keys()].some((r) => r.startsWith('refs/remotes/') && r.endsWith(`/${name}`));

export const checkout: GitCommand = (ctx, args) => {
  const a = parseArgs('checkout', args, { flags: { force: 'f', detach: '' }, options: { b: 'b', B: 'B' } });
  const repo = ctx.repo;
  const newBranch = a.opt('b') ?? a.opt('B');
  if (newBranch) {
    switchToBranch(ctx, newBranch, {
      create: true,
      force: !!a.opt('B'),
      start: a.positional[0],
      verb: 'checkout',
    });
    return;
  }
  // checkout [<rev>] -- <paths>: restaura arquivos
  if (
    a.paths.length ||
    (a.positional.length &&
      !tryResolve(repo, a.positional[0]!) &&
      a.positional[0] !== '-' &&
      !hasRemoteBranch(repo, a.positional[0]!))
  ) {
    const source =
      a.paths.length && a.positional[0] ? getCommit(repo, resolveRev(repo, a.positional[0])).tree : null;
    const specs = a.paths.length ? a.paths : a.positional;
    let count = 0;
    for (const spec of specs) {
      const pool = source ?? repo.index;
      const matched = matchPaths(Object.keys(pool), spec);
      if (!matched.length)
        throw new GitError(`error: pathspec '${spec}' did not match any file(s) known to git`, 1);
      for (const p of matched) {
        repo.worktree[p] = pool[p]!;
        if (source) repo.index[p] = pool[p]!;
        count++;
      }
    }
    ctx.out.push(`Updated ${count} path${count === 1 ? '' : 's'} from ${source ? 'the tree' : 'the index'}`);
    return;
  }
  let target = a.positional[0];
  if (!target) throw new GitError('fatal: you must specify a branch to checkout', 128);
  if (target === '-') target = previousBranch(repo);
  if (repo.refs.has(heads(target)) || (!tryResolve(repo, target) && hasRemoteBranch(repo, target))) {
    switchToBranch(ctx, target, { verb: 'checkout' });
  } else {
    detachAt(ctx, target);
  }
};

// ---------------------------------------------------------------- reset / restore

export const reset: GitCommand = (ctx, args) => {
  const a = parseArgs('reset', args, { flags: { soft: '', mixed: '', hard: '', merge: '', quiet: 'q' } });
  const repo = ctx.repo;
  const modes = ['soft', 'mixed', 'hard', 'merge'].filter((m) => a.flags.has(m));
  if (modes.length > 1) throw new GitError('fatal: options --soft, --mixed, --hard are mutually exclusive');

  // reset [<rev>] -- <paths> / reset <paths>: só tira do staging
  const first = a.positional[0];
  const firstIsRev =
    first !== undefined && tryResolve(repo, first) !== null && !(first in repo.index && !modes.length);
  if (a.paths.length || (first !== undefined && !firstIsRev)) {
    if (modes.length) throw new GitError(`fatal: Cannot do ${modes[0]} reset with paths.`);
    const source = firstIsRev ? getCommit(repo, resolveRev(repo, first!)).tree : headTree(repo);
    const specs = a.paths.length ? a.paths : a.positional;
    for (const spec of specs) {
      const matched = matchPaths([...Object.keys(repo.index), ...Object.keys(source)], spec);
      if (!matched.length)
        throw new GitError(
          `fatal: ambiguous argument '${spec}': unknown revision or path not in the working tree.`,
        );
      for (const p of matched) {
        if (source[p] === undefined) delete repo.index[p];
        else repo.index[p] = source[p]!;
      }
    }
    const unstaged = workStatus(repo).unstaged;
    if (unstaged.length && !a.flags.has('quiet')) {
      ctx.out.push(
        'Unstaged changes after reset:',
        ...unstaged.map((u) => `${u.kind === 'deleted' ? 'D' : 'M'}\t${u.path}`),
      );
    }
    return;
  }

  const mode = (modes[0] === 'merge' ? 'hard' : modes[0]) ?? 'mixed';
  const spec = first ?? 'HEAD';
  const target = resolveRev(repo, spec);
  const old = requireHead(repo);
  const targetTree = getCommit(repo, target).tree;

  repo.special.set('ORIG_HEAD', old);
  advanceHead(ctx, target, `reset: moving to ${spec}`);

  if (repo.op?.kind === 'merge' || repo.op?.kind === 'cherry-pick') {
    const kind = repo.op.kind;
    clearOperation(repo);
    ctx.events.push({ type: 'op-aborted', repo: repo.id, op: kind });
  }

  if (mode === 'soft') return;
  if (mode === 'mixed') {
    repo.index = { ...targetTree };
    repo.conflicts.clear();
    const unstaged = workStatus(repo).unstaged;
    if (unstaged.length && !a.flags.has('quiet')) {
      ctx.out.push(
        'Unstaged changes after reset:',
        ...unstaged.map((u) => `${u.kind === 'deleted' ? 'D' : 'M'}\t${u.path}`),
      );
    }
    return;
  }
  hardReset(repo, targetTree);
  if (!a.flags.has('quiet')) ctx.out.push(`HEAD is now at ${oneline(repo, target)}`);
};

export const restore: GitCommand = (ctx, args) => {
  const a = parseArgs('restore', args, { flags: { staged: 'S', worktree: 'W' }, options: { source: 's' } });
  const repo = ctx.repo;
  const staged = a.flags.has('staged');
  const worktree = a.flags.has('worktree') || !staged;
  const sourceSpec = a.opt('source');
  const specs = [...a.positional, ...a.paths];
  if (!specs.length) throw new GitError('fatal: you must specify path(s) to restore');
  for (const spec of specs) {
    const source: Tree = sourceSpec
      ? getCommit(repo, resolveRev(repo, sourceSpec)).tree
      : staged
        ? headTree(repo)
        : repo.index;
    const matched = matchPaths(
      [...Object.keys(source), ...Object.keys(repo.index), ...Object.keys(repo.worktree)],
      spec,
    );
    if (!matched.length)
      throw new GitError(`error: pathspec '${spec}' did not match any file(s) known to git`, 1);
    for (const p of matched) {
      if (repo.conflicts.has(p) && worktree && !staged)
        throw new GitError(`error: path '${p}' is unmerged`, 1);
      const content = source[p];
      if (staged) {
        if (content === undefined) delete repo.index[p];
        else repo.index[p] = content;
      }
      if (worktree) {
        const from = staged || sourceSpec ? content : repo.index[p];
        if (from === undefined) delete repo.worktree[p];
        else repo.worktree[p] = from;
      }
    }
  }
};

export { decorations };
