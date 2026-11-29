// Operações básicas de um repositório: refs, HEAD, reflog, revisões e cópia de trabalho.

import type { GitEvent } from './events';
import { getCommit, short, subject } from './graph';
import type { Files, Hash, Head, Repo, Tree } from './types';

export function createRepo(id: string, opts: { bare?: boolean } = {}): Repo {
  return {
    id,
    bare: !!opts.bare,
    objects: new Map(),
    refs: new Map(),
    head: { kind: 'branch', ref: 'refs/heads/main' },
    special: new Map(),
    index: {},
    worktree: {},
    conflicts: new Map(),
    reflogs: new Map(),
    remotes: new Map(),
    upstreams: new Map(),
    config: new Map(),
    op: null,
    protectedBranches: new Set(),
  };
}

/** Erro "esperado" de um comando: vira saída no terminal e código de saída. */
export class GitError extends Error {
  constructor(
    public output: string,
    public exitCode = 128,
  ) {
    super(output);
  }
}

export interface Ctx {
  repo: Repo;
  now: number;
  out: string[];
  events: GitEvent[];
  /** código de saída quando o comando para no meio sem desfazer o estado (ex.: conflito) */
  exitCode?: number;
}

export const heads = (name: string) => `refs/heads/${name}`;
export const shortRef = (ref: string) => ref.replace(/^refs\/(heads|remotes|tags)\//, '');

export function headHash(repo: Repo): Hash | null {
  return repo.head.kind === 'detached' ? repo.head.hash : (repo.refs.get(repo.head.ref) ?? null);
}

export function requireHead(repo: Repo): Hash {
  const h = headHash(repo);
  if (!h) throw new GitError("fatal: your current branch 'main' does not have any commits yet");
  return h;
}

/** nome curto da branch atual, ou null em detached HEAD */
export function currentBranch(repo: Repo): string | null {
  return repo.head.kind === 'branch' ? shortRef(repo.head.ref) : null;
}

export function headTree(repo: Repo): Tree {
  const h = headHash(repo);
  return h ? getCommit(repo, h).tree : {};
}

function pushReflog(repo: Repo, key: string, old: Hash | null, next: Hash, time: number, message: string) {
  const list = repo.reflogs.get(key) ?? [];
  list.push({ old, new: next, time, message });
  repo.reflogs.set(key, list);
}

/**
 * Move uma ref e registra no reflog. Se a ref é a branch atual, o reflog do HEAD
 * também recebe a entrada (como no Git).
 */
export function updateRef(
  ctx: Ctx,
  ref: string,
  next: Hash | null,
  message: string,
  opts: { reflogHead?: boolean } = {},
) {
  const repo = ctx.repo;
  const old = repo.refs.get(ref) ?? null;
  if (next === null) {
    repo.refs.delete(ref);
    repo.reflogs.delete(ref);
  } else {
    repo.refs.set(ref, next);
    if (!ref.startsWith('refs/remotes/') || old !== next) pushReflog(repo, ref, old, next, ctx.now, message);
    const isCurrent = repo.head.kind === 'branch' && repo.head.ref === ref;
    if (isCurrent && opts.reflogHead !== false) pushReflog(repo, 'HEAD', old, next, ctx.now, message);
  }
  if (old !== next)
    ctx.events.push({ type: 'ref-moved', repo: repo.id, ref, from: old, to: next, reason: message });
}

/** Muda para onde o HEAD aponta (branch ou detached) e registra no reflog do HEAD. */
export function setHead(ctx: Ctx, head: Head, message: string) {
  const repo = ctx.repo;
  const from = repo.head;
  const oldHash = headHash(repo);
  repo.head = head;
  const newHash = headHash(repo);
  if (newHash) pushReflog(repo, 'HEAD', oldHash, newHash, ctx.now, message);
  if (JSON.stringify(from) !== JSON.stringify(head))
    ctx.events.push({ type: 'head-moved', repo: repo.id, from, to: head });
}

/** Avança o HEAD para um commit novo: move a branch atual ou o HEAD solto. */
export function advanceHead(ctx: Ctx, next: Hash, message: string) {
  const repo = ctx.repo;
  if (repo.head.kind === 'branch') updateRef(ctx, repo.head.ref, next, message);
  else setHead(ctx, { kind: 'detached', hash: next }, message);
}

// ---------------------------------------------------------------- revisões

const unknownRev = (spec: string) =>
  new GitError(
    `fatal: ambiguous argument '${spec}': unknown revision or path not in the working tree.\n` +
      `Use '--' to separate paths from revisions, like this:\n'git <command> [<revision>...] -- [<file>...]'`,
  );

function resolveName(repo: Repo, name: string): Hash | null {
  if (name === 'HEAD' || name === '@') return headHash(repo);
  if (repo.special.has(name)) return repo.special.get(name)!;
  for (const candidate of [name, `refs/heads/${name}`, `refs/tags/${name}`, `refs/remotes/${name}`]) {
    const h = repo.refs.get(candidate);
    if (h) return h;
  }
  // nome de remoto sozinho ("origin") significa origin/HEAD -> origin/main
  if (repo.remotes.has(name)) return repo.refs.get(`refs/remotes/${name}/main`) ?? null;
  if (/^[0-9a-f]{4,40}$/.test(name)) {
    const matches = [...repo.objects.keys()].filter((h) => h.startsWith(name));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new GitError(`error: short object ID ${name} is ambiguous`);
  }
  return null;
}

/** Resolve uma revisão: HEAD, main, origin/main, a7c41e2, HEAD~2, main^2, HEAD@{3}, ORIG_HEAD... */
export function resolveRev(repo: Repo, spec: string): Hash {
  const m = /^(.*?)((?:[~^]\d*)*)$/.exec(spec);
  let base = m?.[1] ?? spec;
  const ops = m?.[2] ?? '';
  let hash: Hash | null;

  const reflogMatch = /^(.*)@\{(\d+)\}$/.exec(base);
  if (reflogMatch) {
    const who = reflogMatch[1] || 'HEAD';
    const n = Number(reflogMatch[2]);
    const key = who === 'HEAD' ? 'HEAD' : who.startsWith('refs/') ? who : `refs/heads/${who}`;
    const log = repo.reflogs.get(key) ?? [];
    const entry = log[log.length - 1 - n];
    if (!entry) throw new GitError(`fatal: log for '${who}' only has ${log.length} entries`);
    hash = entry.new;
  } else {
    if (base === '') base = 'HEAD';
    hash = resolveName(repo, base);
  }
  if (!hash) throw unknownRev(spec);

  for (const op of ops.match(/[~^]\d*/g) ?? []) {
    const n = op.length > 1 ? Number(op.slice(1)) : 1;
    if (op[0] === '~') {
      for (let i = 0; i < n; i++) {
        const p: Hash | undefined = getCommit(repo, hash!).parents[0];
        if (!p) throw unknownRev(spec);
        hash = p;
      }
    } else {
      if (n === 0) continue;
      const p: Hash | undefined = getCommit(repo, hash!).parents[n - 1];
      if (!p) throw unknownRev(spec);
      hash = p;
    }
  }
  return hash!;
}

export function tryResolve(repo: Repo, spec: string): Hash | null {
  try {
    return resolveRev(repo, spec);
  } catch {
    return null;
  }
}

export const oneline = (repo: Repo, hash: Hash) => `${short(hash)} ${subject(getCommit(repo, hash))}`;

// ---------------------------------------------------------------- cópia de trabalho

export interface WorkStatus {
  staged: { path: string; kind: 'new file' | 'modified' | 'deleted' }[];
  unstaged: { path: string; kind: 'modified' | 'deleted' }[];
  untracked: string[];
  unmerged: { path: string; kind: string }[];
}

export function workStatus(repo: Repo): WorkStatus {
  const head = headTree(repo);
  const { index, worktree } = repo;
  const staged: WorkStatus['staged'] = [];
  const unstaged: WorkStatus['unstaged'] = [];
  const all = new Set([...Object.keys(head), ...Object.keys(index), ...Object.keys(worktree)]);
  for (const path of [...all].sort()) {
    if (repo.conflicts.has(path)) continue;
    const h = head[path];
    const i = index[path];
    const w = worktree[path];
    if (i !== h)
      staged.push({ path, kind: h === undefined ? 'new file' : i === undefined ? 'deleted' : 'modified' });
    if (i !== undefined && w !== i) unstaged.push({ path, kind: w === undefined ? 'deleted' : 'modified' });
  }
  const untracked = Object.keys(worktree)
    .filter((p) => index[p] === undefined && !repo.conflicts.has(p))
    .sort();
  const unmerged = [...repo.conflicts.values()].map((c) => ({
    path: c.path,
    kind:
      c.kind === 'content'
        ? 'both modified'
        : c.kind === 'add/add'
          ? 'both added'
          : c.kind === 'modify/delete'
            ? 'deleted by them'
            : 'deleted by us',
  }));
  return { staged, unstaged, untracked, unmerged };
}

export function isClean(repo: Repo, opts: { ignoreUntracked?: boolean } = { ignoreUntracked: true }) {
  const s = workStatus(repo);
  return (
    !s.staged.length &&
    !s.unstaged.length &&
    !s.unmerged.length &&
    (opts.ignoreUntracked || !s.untracked.length)
  );
}

/**
 * Antes de trocar o snapshot (checkout, merge, reset de branch...), o Git verifica se
 * alguma mudança local seria sobrescrita. Devolve os caminhos problemáticos.
 */
export function blockedPaths(repo: Repo, from: Tree, to: Tree): { dirty: string[]; untracked: string[] } {
  const dirty: string[] = [];
  const untracked: string[] = [];
  const all = new Set([...Object.keys(from), ...Object.keys(to)]);
  for (const path of [...all].sort()) {
    if (from[path] === to[path]) continue;
    const tracked = repo.index[path] !== undefined || from[path] !== undefined;
    if (!tracked) {
      if (repo.worktree[path] !== undefined && repo.worktree[path] !== to[path]) untracked.push(path);
      continue;
    }
    const localChange = repo.index[path] !== from[path] || repo.worktree[path] !== repo.index[path];
    if (localChange) dirty.push(path);
  }
  return { dirty, untracked };
}

export function assertCanSwitch(repo: Repo, from: Tree, to: Tree, verb: 'checkout' | 'merge') {
  const { dirty, untracked } = blockedPaths(repo, from, to);
  if (dirty.length) {
    const action =
      verb === 'checkout'
        ? 'Please commit your changes or stash them before you switch branches.'
        : 'Please commit your changes or stash them before you merge.';
    throw new GitError(
      `error: Your local changes to the following files would be overwritten by ${verb}:\n` +
        dirty.map((p) => `\t${p}`).join('\n') +
        `\n${action}\nAborting`,
      1,
    );
  }
  if (untracked.length) {
    throw new GitError(
      `error: The following untracked working tree files would be overwritten by ${verb}:\n` +
        untracked.map((p) => `\t${p}`).join('\n') +
        `\nPlease move or remove them before you ${verb === 'checkout' ? 'switch branches' : 'merge'}.\nAborting`,
      1,
    );
  }
}

/**
 * Troca o snapshot de `from` para `to` no index e na cópia de trabalho, mexendo só
 * nos arquivos que mudam entre os dois (mudanças locais nos outros arquivos ficam).
 */
export function moveSnapshot(repo: Repo, from: Tree, to: Tree) {
  const all = new Set([...Object.keys(from), ...Object.keys(to)]);
  for (const path of all) {
    if (from[path] === to[path]) continue;
    const content = to[path];
    if (content === undefined) {
      delete repo.index[path];
      delete repo.worktree[path];
    } else {
      repo.index[path] = content;
      repo.worktree[path] = content;
    }
  }
}

/** Index e cópia de trabalho iguais ao snapshot (arquivos não rastreados continuam). */
export function hardReset(repo: Repo, to: Tree) {
  const tracked = new Set([
    ...Object.keys(repo.index),
    ...Object.keys(headTree(repo)),
    ...repo.conflicts.keys(),
  ]);
  for (const path of tracked) {
    if (to[path] === undefined) delete repo.worktree[path];
  }
  repo.index = { ...to };
  for (const [path, content] of Object.entries(to)) repo.worktree[path] = content;
  repo.conflicts.clear();
}

export const cloneFiles = (t: Tree): Files => ({ ...t });

export function clearOperation(repo: Repo) {
  repo.op = null;
  repo.special.delete('MERGE_HEAD');
  repo.special.delete('CHERRY_PICK_HEAD');
  repo.conflicts.clear();
}
