// Comandos que juntam histórias: merge, rebase, cherry-pick e revert.

import { getCommit, isAncestor, mergeBase, patchId, revList, short, subject } from '../graph';
import {
  GitError,
  advanceHead,
  blockedPaths,
  clearOperation,
  currentBranch,
  hardReset,
  headTree,
  isClean,
  moveSnapshot,
  oneline,
  requireHead,
  resolveRev,
  setHead,
  shortRef,
  updateRef,
  workStatus,
} from '../repo';
import { diffstat, mergeTrees } from '../text';
import type { MergeLabels, TreeMergeResult } from '../text';
import type { Hash, RebaseOp, Repo, Tree } from '../types';
import type { GitCommand, GitCtx } from './context';
import { gitDate } from '../format';
import { createCommit, parseArgs } from './context';
import { commit, switchCmd } from './local';

// ---------------------------------------------------------------- aplicar resultado de merge

/** Escreve o resultado de um merge de 3 vias no index, na cópia de trabalho e na lista de conflitos. */
function applyMergeResult(
  ctx: GitCtx,
  from: Tree,
  result: TreeMergeResult,
  theirsLabel: string,
  ours: Tree,
  theirs: Tree,
  base: Tree,
) {
  const repo = ctx.repo;
  const blocked = blockedPaths(repo, from, result.worktree);
  if (blocked.dirty.length) {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'dirty-worktree', paths: blocked.dirty });
    throw new GitError(
      'error: Your local changes to the following files would be overwritten by merge:\n' +
        blocked.dirty.map((p) => `\t${p}`).join('\n') +
        '\nPlease commit your changes or stash them before you merge.\nAborting',
      1,
    );
  }
  if (blocked.untracked.length) {
    ctx.events.push({
      type: 'refused',
      repo: repo.id,
      code: 'untracked-overwritten',
      paths: blocked.untracked,
    });
    throw new GitError(
      'error: The following untracked working tree files would be overwritten by merge:\n' +
        blocked.untracked.map((p) => `\t${p}`).join('\n') +
        '\nPlease move or remove them before you merge.\nAborting',
      1,
    );
  }
  const conflictPaths = new Set(result.conflicts.map((c) => c.path));
  const all = new Set([...Object.keys(from), ...Object.keys(result.worktree)]);
  for (const p of all) {
    if (from[p] === result.worktree[p] && !conflictPaths.has(p)) continue;
    const w = result.worktree[p];
    if (w === undefined) delete repo.worktree[p];
    else repo.worktree[p] = w;
    if (conflictPaths.has(p)) delete repo.index[p];
    else if (result.index[p] === undefined) delete repo.index[p];
    else repo.index[p] = result.index[p]!;
  }
  for (const c of result.conflicts) repo.conflicts.set(c.path, c);

  // mensagens no estilo do Git
  const lines: string[] = [];
  for (const p of [...all].sort()) {
    const bothChanged =
      ours[p] !== base[p] &&
      theirs[p] !== base[p] &&
      ours[p] !== undefined &&
      theirs[p] !== undefined &&
      ours[p] !== theirs[p];
    if (bothChanged) lines.push(`Auto-merging ${p}`);
    const c = result.conflicts.find((x) => x.path === p);
    if (!c) continue;
    if (c.kind === 'content') lines.push(`CONFLICT (content): Merge conflict in ${p}`);
    else if (c.kind === 'add/add') lines.push(`CONFLICT (add/add): Merge conflict in ${p}`);
    else if (c.kind === 'modify/delete')
      lines.push(
        `CONFLICT (modify/delete): ${p} deleted in ${theirsLabel} and modified in HEAD.  Version HEAD of ${p} left in tree.`,
      );
    else
      lines.push(
        `CONFLICT (modify/delete): ${p} deleted in HEAD and modified in ${theirsLabel}.  Version ${theirsLabel} of ${p} left in tree.`,
      );
  }
  ctx.out.push(...lines);
}

const sameTree = (a: Tree, b: Tree) => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
};

function conflictEvent(
  ctx: GitCtx,
  op: 'merge' | 'rebase' | 'cherry-pick',
  ours: { label: string; hash: Hash },
  theirs: { label: string; hash: Hash },
) {
  ctx.events.push({
    type: 'conflict',
    repo: ctx.repo.id,
    op,
    files: [...ctx.repo.conflicts.values()].map((c) => ({ path: c.path, kind: c.kind })),
    ours,
    theirs,
  });
}

// ---------------------------------------------------------------- merge

export function defaultMergeMessage(repo: Repo, spec: string): string {
  let msg: string;
  if (repo.refs.has(`refs/heads/${spec}`)) msg = `Merge branch '${spec}'`;
  else if (repo.refs.has(`refs/remotes/${spec}`)) msg = `Merge remote-tracking branch '${spec}'`;
  else msg = `Merge commit '${spec}'`;
  const cur = currentBranch(repo);
  if (cur && cur !== 'main' && cur !== 'master') msg += ` into ${cur}`;
  return msg;
}

export interface MergeOptions {
  theirs: Hash;
  /** aparece nos marcadores >>>>>>> e no reflog */
  label: string;
  message: string;
  noFf?: boolean;
  ffOnly?: boolean;
}

export function doMerge(ctx: GitCtx, o: MergeOptions) {
  const repo = ctx.repo;
  const head = requireHead(repo);
  if (isAncestor(repo, o.theirs, head)) {
    ctx.out.push('Already up to date.');
    return;
  }
  const oursTree = headTree(repo);
  const theirsTree = getCommit(repo, o.theirs).tree;

  if (isAncestor(repo, head, o.theirs) && !o.noFf) {
    const blocked = blockedPaths(repo, oursTree, theirsTree);
    if (blocked.dirty.length || blocked.untracked.length) {
      applyMergeResult(
        ctx,
        oursTree,
        { worktree: { ...theirsTree }, index: { ...theirsTree }, conflicts: [] },
        o.label,
        oursTree,
        theirsTree,
        oursTree,
      );
    }
    ctx.out.push(
      `Updating ${short(head)}..${short(o.theirs)}`,
      'Fast-forward',
      ...diffstat(oursTree, theirsTree, { perFile: true }),
    );
    moveSnapshot(repo, oursTree, theirsTree);
    repo.special.set('ORIG_HEAD', head);
    advanceHead(ctx, o.theirs, `merge ${o.label}: Fast-forward`);
    ctx.events.push({
      type: 'fast-forward',
      repo: repo.id,
      ref: repo.head.kind === 'branch' ? repo.head.ref : 'HEAD',
      from: head,
      to: o.theirs,
    });
    return;
  }
  if (o.ffOnly) {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'divergent-pull' });
    throw new GitError('fatal: Not possible to fast-forward, aborting.');
  }

  const base = mergeBase(repo, head, o.theirs);
  const baseTree = base ? getCommit(repo, base).tree : {};
  const labels: MergeLabels = { ours: 'HEAD', theirs: o.label };
  const result = mergeTrees(baseTree, oursTree, theirsTree, labels);
  applyMergeResult(ctx, oursTree, result, o.label, oursTree, theirsTree, baseTree);
  repo.special.set('ORIG_HEAD', head);

  if (result.conflicts.length) {
    repo.op = { kind: 'merge', mergeHead: o.theirs, message: o.message, origHead: head };
    repo.special.set('MERGE_HEAD', o.theirs);
    ctx.out.push('Automatic merge failed; fix conflicts and then commit the result.');
    ctx.exitCode = 1;
    ctx.events.push({ type: 'op-started', repo: repo.id, op: 'merge' });
    conflictEvent(ctx, 'merge', { label: 'HEAD', hash: head }, { label: o.label, hash: o.theirs });
    return;
  }

  const c = createCommit(ctx, { tree: result.index, parents: [head, o.theirs], message: o.message }, 'merge');
  advanceHead(ctx, c.hash, `merge ${o.label}: Merge made by the 'ort' strategy.`);
  ctx.out.push("Merge made by the 'ort' strategy.", ...diffstat(oursTree, c.tree, { perFile: true }));
}

export const merge: GitCommand = (ctx, args) => {
  const a = parseArgs('merge', args, {
    flags: { abort: '', continue: '', 'no-ff': '', 'ff-only': '', 'no-edit': '' },
    options: { message: 'm' },
  });
  const repo = ctx.repo;
  if (a.flags.has('abort')) {
    if (repo.op?.kind !== 'merge')
      throw new GitError('fatal: There is no merge to abort (MERGE_HEAD missing).');
    hardReset(repo, headTree(repo));
    clearOperation(repo);
    ctx.events.push({ type: 'op-aborted', repo: repo.id, op: 'merge' });
    return;
  }
  if (a.flags.has('continue')) {
    if (repo.op?.kind !== 'merge')
      throw new GitError('fatal: There is no merge in progress (MERGE_HEAD missing).');
    commit(ctx, []);
    return;
  }
  if (repo.op?.kind === 'merge') {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'op-in-progress' });
    throw new GitError(
      "error: Merging is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm <file>'\nhint: as appropriate to mark resolution and make a commit.\nfatal: Exiting because of an unresolved conflict.",
    );
  }
  if (repo.op) throw new GitError(`fatal: You have not concluded your ${repo.op.kind}.`);
  let spec = a.positional[0];
  if (!spec) {
    const cur = currentBranch(repo);
    const up = cur ? repo.upstreams.get(cur) : undefined;
    if (!up) throw new GitError('fatal: No remote for the current branch.');
    spec = `${up.remote}/${shortRef(up.merge)}`;
  }
  const theirs = resolveRev(repo, spec);
  doMerge(ctx, {
    theirs,
    label: spec,
    message: a.opt('message') ?? defaultMergeMessage(repo, spec),
    noFf: a.flags.has('no-ff'),
    ffOnly: a.flags.has('ff-only'),
  });
};

// ---------------------------------------------------------------- picks (rebase / cherry-pick)

type PickResult = { kind: 'committed'; hash: Hash } | { kind: 'empty' } | { kind: 'conflict' };

function pick(ctx: GitCtx, hash: Hash, via: 'rebase' | 'cherry-pick', reflogPrefix: string): PickResult {
  const repo = ctx.repo;
  const c = getCommit(repo, hash);
  const head = requireHead(repo);
  const oursTree = headTree(repo);
  const parentTree = c.parents[0] ? getCommit(repo, c.parents[0]).tree : {};
  const theirsLabel = `${short(hash)} (${subject(c)})`;
  const result = mergeTrees(parentTree, oursTree, c.tree, { ours: 'HEAD', theirs: theirsLabel });
  applyMergeResult(ctx, oursTree, result, theirsLabel, oursTree, c.tree, parentTree);
  if (result.conflicts.length) {
    conflictEvent(ctx, via, { label: 'HEAD', hash: head }, { label: theirsLabel, hash });
    return { kind: 'conflict' };
  }
  if (sameTree(result.index, oursTree)) return { kind: 'empty' };
  const n = createCommit(
    ctx,
    { tree: result.index, parents: [head], message: c.message, author: c.author },
    via,
    hash,
  );
  advanceHead(ctx, n.hash, `${reflogPrefix}: ${subject(c)}`);
  return { kind: 'committed', hash: n.hash };
}

const stoppedHints = (h: Hash, repo: Repo, cmd: 'rebase' | 'cherry-pick') =>
  cmd === 'rebase'
    ? [
        `error: could not apply ${oneline(repo, h).replace(' ', '... ')}`,
        'hint: Resolve all conflicts manually, mark them as resolved with',
        'hint: "git add/rm <conflicted_files>", then run "git rebase --continue".',
        'hint: You can instead skip this commit: run "git rebase --skip".',
        'hint: To abort and get back to the state before "git rebase", run "git rebase --abort".',
        `Could not apply ${oneline(repo, h).replace(' ', '... ')}`,
      ]
    : [
        `error: could not apply ${oneline(repo, h).replace(' ', '... ')}`,
        'hint: After resolving the conflicts, mark them with',
        'hint: "git add/rm <pathspec>", then run',
        'hint: "git cherry-pick --continue".',
        'hint: You can instead skip this commit with "git cherry-pick --skip".',
        'hint: To abort and get back to the state before "git cherry-pick",',
        'hint: run "git cherry-pick --abort".',
      ];

// ---------------------------------------------------------------- rebase

export function startRebase(ctx: GitCtx, upstream: Hash, label: string, ontoHash?: Hash) {
  const repo = ctx.repo;
  if (repo.op)
    throw new GitError(
      `fatal: It seems that there is already a rebase-merge directory, and\nI wonder if you are in the middle of another rebase.`,
    );
  const s = workStatus(repo);
  if (s.unstaged.length || s.unmerged.length) {
    ctx.events.push({
      type: 'refused',
      repo: repo.id,
      code: 'dirty-worktree',
      paths: s.unstaged.map((u) => u.path),
    });
    throw new GitError(
      'error: cannot rebase: You have unstaged changes.\nerror: Please commit or stash them.',
      1,
    );
  }
  if (s.staged.length) {
    ctx.events.push({
      type: 'refused',
      repo: repo.id,
      code: 'dirty-worktree',
      paths: s.staged.map((u) => u.path),
    });
    throw new GitError(
      'error: cannot rebase: Your index contains uncommitted changes.\nerror: Please commit or stash them.',
      1,
    );
  }
  const head = requireHead(repo);
  const onto = ontoHash ?? upstream;
  const headName = repo.head.kind === 'branch' ? repo.head.ref : null;

  if (onto === upstream && isAncestor(repo, upstream, head)) {
    ctx.out.push(headName ? `Current branch ${shortRef(headName)} is up to date.` : 'HEAD is up to date.');
    return;
  }

  const upstreamPatches = new Set(revList(repo, upstream, [head]).map((h) => patchId(repo, h)));
  const candidates = revList(repo, head, [upstream]).filter((h) => getCommit(repo, h).parents.length <= 1);
  const todo: Hash[] = [];
  for (const h of candidates) {
    if (upstreamPatches.has(patchId(repo, h))) {
      ctx.out.push(`warning: skipped previously applied commit ${short(h)}`);
    } else todo.push(h);
  }
  if (todo.length !== candidates.length) {
    ctx.out.push(
      'hint: use --reapply-cherry-picks to include skipped commits',
      'hint: Disable this message with "git config advice.skippedCherryPicks false"',
    );
  }

  repo.special.set('ORIG_HEAD', head);
  const fromTree = headTree(repo);
  const ontoTree = getCommit(repo, onto).tree;
  moveSnapshot(repo, fromTree, ontoTree);
  setHead(ctx, { kind: 'detached', hash: onto }, `rebase (start): checkout ${label}`);
  repo.op = {
    kind: 'rebase',
    headName,
    onto,
    origHead: head,
    todo,
    current: null,
    done: 0,
    total: todo.length,
  };
  ctx.events.push({ type: 'op-started', repo: repo.id, op: 'rebase' });
  runRebase(ctx);
}

function runRebase(ctx: GitCtx) {
  const repo = ctx.repo;
  const op = repo.op as RebaseOp;
  while (op.todo.length) {
    const h = op.todo.shift()!;
    op.current = h;
    op.done++;
    const r = pick(ctx, h, 'rebase', 'rebase (pick)');
    if (r.kind === 'conflict') {
      ctx.out.push(...stoppedHints(h, repo, 'rebase'));
      ctx.exitCode = 1;
      return;
    }
    if (r.kind === 'empty') ctx.out.push(`dropping ${oneline(repo, h)} -- patch contents already upstream`);
    op.current = null;
  }
  finishRebase(ctx);
}

function finishRebase(ctx: GitCtx) {
  const repo = ctx.repo;
  const op = repo.op as RebaseOp;
  const newHead = requireHead(repo);
  if (op.headName) {
    updateRef(ctx, op.headName, newHead, `rebase (finish): ${op.headName} onto ${op.onto}`);
    setHead(ctx, { kind: 'branch', ref: op.headName }, `rebase (finish): returning to ${op.headName}`);
    ctx.out.push(`Successfully rebased and updated ${op.headName}.`);
  } else {
    ctx.out.push('Successfully rebased and updated detached HEAD.');
  }
  repo.op = null;
  repo.conflicts.clear();
  ctx.events.push({ type: 'op-finished', repo: repo.id, op: 'rebase' });
}

export const rebase: GitCommand = (ctx, args) => {
  const a = parseArgs('rebase', args, {
    flags: { continue: '', abort: '', skip: '', quit: '' },
    options: { onto: '' },
  });
  const repo = ctx.repo;
  const op = repo.op;

  if (a.flags.has('continue') || a.flags.has('abort') || a.flags.has('skip') || a.flags.has('quit')) {
    if (op?.kind !== 'rebase') throw new GitError('fatal: No rebase in progress?');
    if (a.flags.has('abort')) {
      hardReset(repo, getCommit(repo, op.origHead).tree);
      if (op.headName)
        setHead(ctx, { kind: 'branch', ref: op.headName }, `rebase (abort): returning to ${op.headName}`);
      else
        setHead(
          ctx,
          { kind: 'detached', hash: op.origHead },
          `rebase (abort): returning to ${short(op.origHead)}`,
        );
      repo.op = null;
      ctx.events.push({ type: 'op-aborted', repo: repo.id, op: 'rebase' });
      return;
    }
    if (a.flags.has('quit')) {
      repo.op = null;
      repo.conflicts.clear();
      return;
    }
    if (a.flags.has('skip')) {
      hardReset(repo, headTree(repo));
      op.current = null;
      runRebase(ctx);
      return;
    }
    // --continue
    if (repo.conflicts.size) {
      throw new GitError(
        [...repo.conflicts.keys()].map((p) => `${p}: needs merge`).join('\n') +
          '\nYou must edit all merge conflicts and then\nmark them as resolved using git add',
        1,
      );
    }
    if (op.current) {
      const unstaged = workStatus(repo).unstaged;
      if (unstaged.length) {
        throw new GitError(
          'error: cannot rebase: You have unstaged changes.\nerror: additionally, your index contains uncommitted changes.\nerror: Please commit or stash them.',
          1,
        );
      }
      const head = requireHead(repo);
      if (sameTree(repo.index, headTree(repo))) {
        throw new GitError(
          "No changes - did you forget to use 'git add'?\n" +
            'If there is nothing left to stage, chances are that something else\n' +
            'already introduced the same changes; you might want to skip this patch.',
          1,
        );
      }
      const orig = getCommit(repo, op.current);
      const c = createCommit(
        ctx,
        { tree: { ...repo.index }, parents: [head], message: orig.message, author: orig.author },
        'rebase',
        op.current,
      );
      advanceHead(ctx, c.hash, `rebase (continue): ${subject(orig)}`);
      ctx.out.push(
        `[detached HEAD ${short(c.hash)}] ${subject(c)}`,
        ...diffstat(getCommit(repo, head).tree, c.tree, { perFile: false }),
      );
      op.current = null;
    }
    runRebase(ctx);
    return;
  }

  const ontoSpec = a.opt('onto');
  let spec = a.positional[0];
  if (!spec) {
    const cur = currentBranch(repo);
    const up = cur ? repo.upstreams.get(cur) : undefined;
    if (!up) {
      throw new GitError(
        'There is no tracking information for the current branch.\nPlease specify which branch you want to rebase against.\n\n    git rebase <branch>\n',
      );
    }
    spec = `${up.remote}/${shortRef(up.merge)}`;
  }
  if (a.positional[1]) {
    // git rebase <upstream> <branch>: primeiro muda para a branch
    switchCmd(ctx, [a.positional[1]]);
  }
  startRebase(
    ctx,
    resolveRev(repo, spec),
    ontoSpec ?? spec,
    ontoSpec ? resolveRev(repo, ontoSpec) : undefined,
  );
};

// ---------------------------------------------------------------- cherry-pick

export const cherryPick: GitCommand = (ctx, args) => {
  const a = parseArgs('cherry-pick', args, { flags: { continue: '', abort: '', skip: '' } });
  const repo = ctx.repo;
  const op = repo.op;
  if (a.flags.has('abort') || a.flags.has('continue') || a.flags.has('skip')) {
    if (op?.kind !== 'cherry-pick')
      throw new GitError('error: no cherry-pick or revert in progress\nfatal: cherry-pick failed');
    if (a.flags.has('continue')) {
      commit(ctx, []);
      return;
    }
    hardReset(repo, headTree(repo));
    clearOperation(repo);
    ctx.events.push({
      type: a.flags.has('abort') ? 'op-aborted' : 'op-finished',
      repo: repo.id,
      op: 'cherry-pick',
    });
    return;
  }
  if (op)
    throw new GitError(
      `error: ${op.kind} is already in progress\nhint: try "git ${op.kind} (--continue | --abort)"`,
    );
  if (!a.positional.length)
    throw new GitError(
      'usage: git cherry-pick [--edit] [-n] [-m <parent-number>] [-s] [-x] [--ff] <commit>...',
      129,
    );
  if (!isClean(repo)) {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'dirty-worktree' });
    throw new GitError(
      'error: your local changes would be overwritten by cherry-pick.\nhint: commit your changes or stash them to proceed.\nfatal: cherry-pick failed',
    );
  }
  for (const spec of a.positional) {
    const h = resolveRev(repo, spec);
    const c = getCommit(repo, h);
    if (c.parents.length > 1)
      throw new GitError(
        `error: commit ${h} is a merge but no -m option was given.\nfatal: cherry-pick failed`,
      );
    const head = requireHead(repo);
    const r = pick(ctx, h, 'cherry-pick', 'cherry-pick');
    if (r.kind === 'conflict') {
      repo.op = { kind: 'cherry-pick', commit: h, origHead: head };
      repo.special.set('CHERRY_PICK_HEAD', h);
      ctx.events.push({ type: 'op-started', repo: repo.id, op: 'cherry-pick' });
      ctx.out.push(...stoppedHints(h, repo, 'cherry-pick'));
      ctx.exitCode = 1;
      return;
    }
    if (r.kind === 'empty') {
      throw new GitError(
        `On branch ${currentBranch(repo) ?? 'HEAD'}\nYou are currently cherry-picking commit ${short(h)}.\n\nnothing to commit, working tree clean\nThe previous cherry-pick is now empty, possibly due to conflict resolution.`,
        1,
      );
    }
    const n = getCommit(repo, r.hash);
    ctx.out.push(
      `[${currentBranch(repo) ?? 'detached HEAD'} ${short(n.hash)}] ${subject(n)}`,
      ` Date: ${gitDate(n.author.time)}`,
    );
    ctx.out.push(...diffstat(getCommit(repo, head).tree, n.tree, { perFile: false }));
  }
};

// ---------------------------------------------------------------- revert

export const revert: GitCommand = (ctx, args) => {
  const a = parseArgs('revert', args, { flags: { 'no-edit': '' } });
  const repo = ctx.repo;
  if (!a.positional.length)
    throw new GitError('usage: git revert [--[no-]edit] [-n] [-m <parent-number>] [-s] <commit>...', 129);
  if (!isClean(repo))
    throw new GitError(
      'error: your local changes would be overwritten by revert.\nhint: commit your changes or stash them to proceed.\nfatal: revert failed',
    );
  for (const spec of a.positional) {
    const h = resolveRev(repo, spec);
    const c = getCommit(repo, h);
    if (c.parents.length > 1)
      throw new GitError(`error: commit ${h} is a merge but no -m option was given.\nfatal: revert failed`);
    const head = requireHead(repo);
    const oursTree = headTree(repo);
    const parentTree = c.parents[0] ? getCommit(repo, c.parents[0]).tree : {};
    const result = mergeTrees(c.tree, oursTree, parentTree, {
      ours: 'HEAD',
      theirs: `parent of ${short(h)} (${subject(c)})`,
    });
    if (result.conflicts.length) {
      throw new GitError(
        `error: could not revert ${oneline(repo, h).replace(' ', '... ')}\nhint: o simulador ainda não suporta conflitos em revert; use um merge ou um commit manual`,
        1,
      );
    }
    applyMergeResult(ctx, oursTree, result, '', oursTree, parentTree, c.tree);
    const message = `Revert "${subject(c)}"\n\nThis reverts commit ${h}.`;
    const n = createCommit(ctx, { tree: result.index, parents: [head], message }, 'commit');
    advanceHead(ctx, n.hash, `revert: ${subject(n)}`);
    ctx.out.push(
      `[${currentBranch(repo) ?? 'detached HEAD'} ${short(n.hash)}] ${subject(n)}`,
      ...diffstat(oursTree, n.tree, { perFile: false }),
    );
  }
};
