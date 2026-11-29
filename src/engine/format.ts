// Formatação no estilo da saída do Git.

import { diffComm } from 'node-diff3';
import { getCommit, reachable, short, subject } from './graph';
import { headHash } from './repo';
import { toLines } from './text';
import type { Hash, Repo, Signature } from './types';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Sat Nov 28 10:12:03 2026 -0300" (fuso fixo do mundo simulado: -03:00) */
export function gitDate(time: number): string {
  const d = new Date((time - 3 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} ${d.getUTCFullYear()} -0300`
  );
}

export const person = (s: Signature) => `${s.name} <${s.email}>`;

/** "(HEAD -> main, origin/main, tag: v1)" */
export function decorations(repo: Repo, hash: Hash): string {
  const parts: string[] = [];
  const head = repo.head;
  if (head.kind === 'detached' && head.hash === hash) parts.push('HEAD');
  const locals = [...repo.refs].filter(([r, h]) => h === hash && r.startsWith('refs/heads/')).map(([r]) => r);
  locals.sort((a, b) =>
    head.kind === 'branch' && a === head.ref
      ? -1
      : head.kind === 'branch' && b === head.ref
        ? 1
        : a.localeCompare(b),
  );
  for (const ref of locals) {
    const name = ref.slice('refs/heads/'.length);
    parts.push(head.kind === 'branch' && head.ref === ref ? `HEAD -> ${name}` : name);
  }
  for (const [ref, h] of [...repo.refs].sort()) {
    if (h !== hash) continue;
    if (ref.startsWith('refs/tags/')) parts.push(`tag: ${ref.slice(10)}`);
    else if (ref.startsWith('refs/remotes/')) parts.push(ref.slice(13));
  }
  return parts.length ? `(${parts.join(', ')})` : '';
}

/** Commits para o `git log`, do mais novo para o mais antigo. */
export function logOrder(repo: Repo, starts: Hash[]): Hash[] {
  const seen = new Set<Hash>();
  const stack = [...starts];
  while (stack.length) {
    const h = stack.pop()!;
    if (seen.has(h)) continue;
    seen.add(h);
    stack.push(...getCommit(repo, h).parents);
  }
  // data do commit, desempate topológico (filho antes do pai)
  const depth = new Map<Hash, number>();
  const depthOf = (h: Hash): number => {
    if (depth.has(h)) return depth.get(h)!;
    const c = getCommit(repo, h);
    const d = c.parents.length ? 1 + Math.max(...c.parents.map(depthOf)) : 0;
    depth.set(h, d);
    return d;
  };
  return [...seen].sort((a, b) => {
    const ca = getCommit(repo, a);
    const cb = getCommit(repo, b);
    return cb.committer.time - ca.committer.time || depthOf(b) - depthOf(a);
  });
}

export function logLine(repo: Repo, hash: Hash): string {
  const deco = decorations(repo, hash);
  return `${short(hash)}${deco ? ' ' + deco : ''} ${subject(getCommit(repo, hash))}`;
}

export function logFull(repo: Repo, hash: Hash): string[] {
  const c = getCommit(repo, hash);
  const deco = decorations(repo, hash);
  const lines = [`commit ${hash}${deco ? ' ' + deco : ''}`];
  if (c.parents.length > 1) lines.push(`Merge: ${c.parents.map(short).join(' ')}`);
  lines.push(`Author: ${person(c.author)}`, `Date:   ${gitDate(c.author.time)}`, '');
  for (const l of c.message.split('\n')) lines.push(l ? `    ${l}` : '');
  return lines;
}

/**
 * Desenha o grafo em ASCII como `git log --graph --oneline` (versão simplificada:
 * uma coluna por linha de desenvolvimento ativa).
 */
export function logGraph(repo: Repo, order: Hash[], line: (h: Hash) => string): string[] {
  const out: string[] = [];
  let columns: (Hash | null)[] = [];
  for (const hash of order) {
    let col = columns.indexOf(hash);
    if (col < 0) {
      col = columns.indexOf(null);
      if (col < 0) col = columns.length;
      columns[col] = hash;
    }
    const parents = getCommit(repo, hash).parents;
    const row = columns.map((c, i) => (i === col ? '*' : c ? '|' : ' ')).join(' ');
    out.push(`${row.trimEnd()} ${line(hash)}`);
    // outras colunas que esperavam o mesmo commit se juntam nele
    const merging = columns.map((c, i) => (c === hash && i !== col ? i : -1)).filter((i) => i >= 0);
    for (const i of merging) columns[i] = null;
    columns[col] = parents[0] ?? null;
    const extra: number[] = [];
    for (const p of parents.slice(1)) {
      if (columns.includes(p)) continue;
      let free = columns.indexOf(null);
      if (free < 0) free = columns.length;
      columns[free] = p;
      extra.push(free);
    }
    if (merging.length) {
      out.push(
        columns
          .map((c, i) => (merging.includes(i) ? '/' : c || i === col ? '|' : ' '))
          .join(' ')
          .trimEnd(),
      );
    }
    if (extra.length) {
      out.push(
        columns
          .map((c, i) => (i === col ? '|' : extra.includes(i) ? '\\' : c ? '|' : ' '))
          .join(' ')
          .trimEnd(),
      );
    }
    while (columns.length && columns[columns.length - 1] === null) columns.pop();
    if (!columns.length) columns = [];
  }
  return out;
}

/** Diff unificado simples (3 linhas de contexto). */
export function unifiedDiff(path: string, before: string | undefined, after: string | undefined): string[] {
  if (before === after) return [];
  const a = before === undefined ? [] : toLines(before);
  const b = after === undefined ? [] : toLines(after);
  const out = [`diff --git a/${path} b/${path}`];
  if (before === undefined) out.push('new file mode 100644');
  if (after === undefined) out.push('deleted file mode 100644');
  out.push(before === undefined ? '--- /dev/null' : `--- a/${path}`);
  out.push(after === undefined ? '+++ /dev/null' : `+++ b/${path}`);

  // linhas anotadas: ' ' contexto, '-' removida, '+' adicionada
  const rows: { t: ' ' | '-' | '+'; s: string; ai: number; bi: number }[] = [];
  let ai = 0;
  let bi = 0;
  for (const part of diffComm(a, b)) {
    if ('common' in part && part.common) {
      for (const s of part.common) rows.push({ t: ' ', s, ai: ai++, bi: bi++ });
    } else {
      for (const s of part.buffer1 ?? []) rows.push({ t: '-', s, ai: ai++, bi });
      for (const s of part.buffer2 ?? []) rows.push({ t: '+', s, ai, bi: bi++ });
    }
  }
  const changed = rows.map((r, i) => (r.t !== ' ' ? i : -1)).filter((i) => i >= 0);
  let i = 0;
  while (i < changed.length) {
    const start = Math.max(0, changed[i]! - 3);
    let end = Math.min(rows.length - 1, changed[i]! + 3);
    while (i + 1 < changed.length && changed[i + 1]! - 3 <= end + 1) {
      i++;
      end = Math.min(rows.length - 1, changed[i]! + 3);
    }
    const hunk = rows.slice(start, end + 1);
    const aCount = hunk.filter((r) => r.t !== '+').length;
    const bCount = hunk.filter((r) => r.t !== '-').length;
    const aStart = (hunk[0]?.ai ?? 0) + (aCount ? 1 : 0);
    const bStart = (hunk[0]?.bi ?? 0) + (bCount ? 1 : 0);
    out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
    for (const r of hunk) out.push(`${r.t}${r.s}`);
    i++;
  }
  return out;
}

/** Commits deixados para trás ao sair de um HEAD solto (aviso do `git switch`). */
export function leftBehind(repo: Repo, leaving: Hash, liveAfter: Set<Hash>): Hash[] {
  const lost: Hash[] = [];
  const stack = [leaving];
  const seen = new Set<Hash>();
  while (stack.length) {
    const h = stack.pop()!;
    if (seen.has(h) || liveAfter.has(h)) continue;
    seen.add(h);
    lost.push(h);
    stack.push(...getCommit(repo, h).parents);
  }
  return lost;
}

export function trackingLines(repo: Repo, branch: string): string[] {
  const up = repo.upstreams.get(branch);
  if (!up) return [];
  const remoteRef = `refs/remotes/${up.remote}/${up.merge.replace('refs/heads/', '')}`;
  const name = remoteRef.slice(13);
  const local = repo.refs.get(`refs/heads/${branch}`);
  const remote = repo.refs.get(remoteRef);
  if (!remote) {
    return [
      `Your branch is based on '${name}', but the upstream is gone.`,
      '  (use "git branch --unset-upstream" to fixup)',
    ];
  }
  if (!local) return [];
  const ahead = countExclusive(repo, local, remote);
  const behind = countExclusive(repo, remote, local);
  const s = (n: number) => (n === 1 ? 'commit' : 'commits');
  if (!ahead && !behind) return [`Your branch is up to date with '${name}'.`];
  if (ahead && !behind)
    return [
      `Your branch is ahead of '${name}' by ${ahead} ${s(ahead)}.`,
      '  (use "git push" to publish your local commits)',
    ];
  if (!ahead && behind)
    return [
      `Your branch is behind '${name}' by ${behind} ${s(behind)}, and can be fast-forwarded.`,
      '  (use "git pull" to update your local branch)',
    ];
  return [
    `Your branch and '${name}' have diverged,`,
    `and have ${ahead} and ${behind} different commits each, respectively.`,
    '  (use "git pull" if you want to integrate the remote branch with yours)',
  ];
}

function countExclusive(repo: Repo, a: Hash, b: Hash): number {
  const seenB = new Set<Hash>();
  const stackB = [b];
  while (stackB.length) {
    const h = stackB.pop()!;
    if (seenB.has(h)) continue;
    seenB.add(h);
    stackB.push(...getCommit(repo, h).parents);
  }
  let n = 0;
  const seen = new Set<Hash>();
  const stack = [a];
  while (stack.length) {
    const h = stack.pop()!;
    if (seen.has(h) || seenB.has(h)) continue;
    seen.add(h);
    n++;
    stack.push(...getCommit(repo, h).parents);
  }
  return n;
}

export { reachable, headHash };
