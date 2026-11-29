// Texto de arquivos: linhas, estatísticas de diff (formato do Git) e merge de 3 vias.

import { diff3Merge, diffComm } from 'node-diff3';
import type { Conflict, Files, Tree } from './types';

/** "a\nb\n" -> ["a","b"]; "" -> [] */
export function toLines(content: string): string[] {
  if (content === '') return [];
  const body = content.endsWith('\n') ? content.slice(0, -1) : content;
  return body.split('\n');
}

export function fromLines(lines: readonly string[]): string {
  return lines.length ? lines.join('\n') + '\n' : '';
}

export interface LineCounts {
  insertions: number;
  deletions: number;
}

export function countLines(before: string | undefined, after: string | undefined): LineCounts {
  const a = before === undefined ? [] : toLines(before);
  const b = after === undefined ? [] : toLines(after);
  let insertions = 0;
  let deletions = 0;
  for (const part of diffComm(a, b)) {
    if ('buffer1' in part && part.buffer1) {
      deletions += part.buffer1.length;
      insertions += part.buffer2?.length ?? 0;
    }
  }
  return { insertions, deletions };
}

export function changedPaths(a: Tree, b: Tree): string[] {
  const all = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...all].filter((p) => a[p] !== b[p]).sort();
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Diffstat no formato do Git.
 * perFile=true -> " arquivo | 3 +++" por linha (saída de merge/pull);
 * perFile=false -> só o resumo (saída de commit).
 */
export function diffstat(from: Tree, to: Tree, opts: { perFile: boolean }): string[] {
  const paths = changedPaths(from, to);
  if (!paths.length) return [];
  const rows = paths.map((path) => ({ path, ...countLines(from[path], to[path]) }));
  const out: string[] = [];
  if (opts.perFile) {
    const nameWidth = Math.max(...rows.map((r) => r.path.length));
    const maxTotal = Math.max(...rows.map((r) => r.insertions + r.deletions));
    const numWidth = String(maxTotal).length;
    const scale = maxTotal > 50 ? 50 / maxTotal : 1;
    for (const r of rows) {
      const total = r.insertions + r.deletions;
      const plus = Math.round(r.insertions * scale) || (r.insertions ? 1 : 0);
      const minus = Math.round(r.deletions * scale) || (r.deletions ? 1 : 0);
      out.push(
        ` ${r.path.padEnd(nameWidth)} | ${String(total).padStart(numWidth)} ${'+'.repeat(plus)}${'-'.repeat(minus)}`,
      );
    }
  }
  const ins = rows.reduce((s, r) => s + r.insertions, 0);
  const del = rows.reduce((s, r) => s + r.deletions, 0);
  let summary = ` ${plural(rows.length, 'file changed', 'files changed')}`;
  if (ins) summary += `, ${plural(ins, 'insertion(+)', 'insertions(+)')}`;
  if (del) summary += `, ${plural(del, 'deletion(-)', 'deletions(-)')}`;
  out.push(summary);
  for (const path of paths) {
    if (from[path] === undefined) out.push(` create mode 100644 ${path}`);
    else if (to[path] === undefined) out.push(` delete mode 100644 ${path}`);
  }
  return out;
}

export interface MergeLabels {
  ours: string;
  theirs: string;
}

/** Merge de 3 vias de um arquivo. Em conflito, devolve o conteúdo com marcadores do Git. */
export function mergeContent(
  base: string,
  ours: string,
  theirs: string,
  labels: MergeLabels,
): { content: string; conflict: boolean } {
  const regions = diff3Merge(toLines(ours), toLines(base), toLines(theirs), { excludeFalseConflicts: true });
  const lines: string[] = [];
  let conflict = false;
  for (const region of regions) {
    if (region.ok) {
      lines.push(...region.ok);
    } else if (region.conflict) {
      // refinamento "zealous" do Git: linhas iguais nas pontas saem do conflito
      const a = [...region.conflict.a];
      const b = [...region.conflict.b];
      const head: string[] = [];
      const tail: string[] = [];
      while (a.length && b.length && a[0] === b[0]) {
        head.push(a.shift()!);
        b.shift();
      }
      while (a.length && b.length && a.at(-1) === b.at(-1)) {
        tail.unshift(a.pop()!);
        b.pop();
      }
      lines.push(...head);
      if (a.length || b.length) {
        conflict = true;
        lines.push(`<<<<<<< ${labels.ours}`, ...a, '=======', ...b, `>>>>>>> ${labels.theirs}`);
      }
      lines.push(...tail);
    }
  }
  return { content: fromLines(lines), conflict };
}

export interface TreeMergeResult {
  /** conteúdo final de cada arquivo na cópia de trabalho (com marcadores onde houver conflito) */
  worktree: Files;
  /** entradas limpas que vão para o index; caminhos em conflito ficam de fora */
  index: Files;
  conflicts: Conflict[];
}

/** Merge de 3 vias de dois snapshots inteiros, arquivo por arquivo, como o `ort` do Git. */
export function mergeTrees(base: Tree, ours: Tree, theirs: Tree, labels: MergeLabels): TreeMergeResult {
  const worktree: Files = {};
  const index: Files = {};
  const conflicts: Conflict[] = [];
  const paths = new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)]);

  for (const path of [...paths].sort()) {
    const b = base[path];
    const o = ours[path];
    const t = theirs[path];
    const take = (content: string | undefined) => {
      if (content !== undefined) {
        worktree[path] = content;
        index[path] = content;
      }
    };

    if (o === t) take(o);
    else if (b === o) take(t);
    else if (b === t) take(o);
    else if (o === undefined || t === undefined) {
      // um lado apagou, o outro modificou: o Git deixa a versão modificada na cópia de trabalho
      const kept = (o ?? t) as string;
      worktree[path] = kept;
      conflicts.push({
        path,
        kind: o === undefined ? 'delete/modify' : 'modify/delete',
        base: b,
        ours: o,
        theirs: t,
      });
    } else {
      const merged = mergeContent(b ?? '', o, t, labels);
      worktree[path] = merged.content;
      if (merged.conflict) {
        conflicts.push({ path, kind: b === undefined ? 'add/add' : 'content', base: b, ours: o, theirs: t });
      } else {
        index[path] = merged.content;
      }
    }
  }
  return { worktree, index, conflicts };
}
