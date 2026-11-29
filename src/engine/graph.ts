// Objetos e o grafo de commits: hashes, ancestrais, merge-base e alcançabilidade.

import { sha1 } from './sha1';
import type { Commit, Hash, Repo, Signature, Tree } from './types';

export const SHORT = 7;
export const short = (hash: Hash) => hash.slice(0, SHORT);

export function treeHash(tree: Tree): Hash {
  const entries = Object.keys(tree)
    .sort()
    .map((path) => `100644 ${path}\0${sha1(`blob ${tree[path]!.length}\0${tree[path]}`)}`);
  return sha1(`tree\0${entries.join('\n')}`);
}

const sig = (s: Signature) => `${s.name} <${s.email}> ${s.time} -0300`;

export function makeCommit(fields: Omit<Commit, 'hash' | 'treeHash'>): Commit {
  const th = treeHash(fields.tree);
  const body = [
    `tree ${th}`,
    ...fields.parents.map((p) => `parent ${p}`),
    `author ${sig(fields.author)}`,
    `committer ${sig(fields.committer)}`,
    '',
    fields.message,
  ].join('\n');
  return { ...fields, treeHash: th, hash: sha1(`commit ${body.length}\0${body}`) };
}

export function getCommit(repo: Repo, hash: Hash): Commit {
  const c = repo.objects.get(hash);
  if (!c) throw new Error(`objeto ${hash} não existe em ${repo.id}`);
  return c;
}

export const subject = (c: Commit) => c.message.split('\n')[0] ?? '';

/** Todos os ancestrais de `hash`, incluindo ele mesmo. */
export function ancestors(repo: Repo, hash: Hash): Set<Hash> {
  const seen = new Set<Hash>();
  const stack = [hash];
  while (stack.length) {
    const h = stack.pop()!;
    if (seen.has(h)) continue;
    seen.add(h);
    const c = repo.objects.get(h);
    if (c) stack.push(...c.parents);
  }
  return seen;
}

/** `a` é ancestral de `b` (ou igual a ele)? */
export const isAncestor = (repo: Repo, a: Hash, b: Hash) => ancestors(repo, b).has(a);

/** Melhor ancestral comum, como `git merge-base`. */
export function mergeBase(repo: Repo, a: Hash, b: Hash): Hash | null {
  const ancA = ancestors(repo, a);
  const common = [...ancestors(repo, b)].filter((h) => ancA.has(h));
  if (!common.length) return null;
  // ficam só os comuns que não são ancestrais de outro comum
  const best = common.filter((h) => !common.some((o) => o !== h && isAncestor(repo, h, o)));
  best.sort((x, y) => getCommit(repo, y).committer.time - getCommit(repo, x).committer.time);
  return best[0] ?? null;
}

/**
 * Commits alcançáveis a partir de `include` e não alcançáveis a partir de `exclude`,
 * em ordem topológica (pais antes dos filhos), como `git rev-list --reverse --topo-order`.
 */
export function revList(repo: Repo, include: Hash, exclude: Hash[]): Hash[] {
  const hidden = new Set<Hash>();
  for (const e of exclude) for (const h of ancestors(repo, e)) hidden.add(h);
  const out: Hash[] = [];
  const visited = new Set<Hash>();
  const visit = (h: Hash) => {
    if (visited.has(h) || hidden.has(h)) return;
    visited.add(h);
    const c = repo.objects.get(h);
    if (!c) return;
    for (const p of c.parents) visit(p);
    out.push(h);
  };
  visit(include);
  return out;
}

/** Commits alcançáveis por branches, tags, branches remotas ou HEAD. O resto é órfão. */
export function reachable(repo: Repo): Set<Hash> {
  const tips: Hash[] = [...repo.refs.values()];
  if (repo.head.kind === 'detached') tips.push(repo.head.hash);
  const seen = new Set<Hash>();
  for (const tip of tips) for (const h of ancestors(repo, tip)) seen.add(h);
  return seen;
}

/** Commits que existem no banco de objetos mas não são alcançáveis (`git fsck --unreachable`). */
export function orphans(repo: Repo): Hash[] {
  const live = reachable(repo);
  return [...repo.objects.keys()].filter((h) => !live.has(h));
}

/** Identidade da mudança de um commit (equivale ao patch-id do Git). */
export function patchId(repo: Repo, hash: Hash): string {
  const c = getCommit(repo, hash);
  const parentTree = c.parents[0] ? getCommit(repo, c.parents[0]).tree : {};
  const paths = new Set([...Object.keys(parentTree), ...Object.keys(c.tree)]);
  const parts = [...paths]
    .sort()
    .filter((p) => parentTree[p] !== c.tree[p])
    .map((p) => `${p}\0${parentTree[p] ?? '\u0000none'}\0${c.tree[p] ?? '\u0000none'}`);
  return sha1(parts.join('\n'));
}
