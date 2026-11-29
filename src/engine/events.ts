// Eventos estruturados emitidos pelo motor, além da saída de texto do terminal.
// A UI usa estes eventos para animar (pacotes, órfãos) e o módulo de explicações
// os transforma em texto didático. Nunca dependa de parsear a saída do terminal.

import type { ConflictKind, Hash, Head } from './types';

export type PushRefResult =
  | 'ok'
  | 'new'
  | 'forced'
  | 'deleted'
  | 'up-to-date'
  | 'rejected-fetch-first'
  | 'rejected-non-fast-forward'
  | 'rejected-stale'
  | 'rejected-protected';

export type GitEvent =
  | {
      type: 'commit-created';
      repo: string;
      hash: Hash;
      parents: Hash[];
      via: 'commit' | 'merge' | 'amend' | 'rebase' | 'cherry-pick';
      /** commit original, quando o novo é uma cópia (rebase, cherry-pick, amend) */
      copyOf?: Hash;
    }
  | { type: 'ref-moved'; repo: string; ref: string; from: Hash | null; to: Hash | null; reason: string }
  | { type: 'head-moved'; repo: string; from: Head; to: Head }
  | { type: 'fast-forward'; repo: string; ref: string; from: Hash; to: Hash }
  /** commits que deixaram de ser alcançáveis por qualquer branch, tag, remoto ou HEAD */
  | { type: 'orphaned'; repo: string; hashes: Hash[] }
  /** commits órfãos que voltaram a ser alcançáveis (ex.: reset para um hash do reflog) */
  | { type: 'recovered'; repo: string; hashes: Hash[] }
  | {
      type: 'conflict';
      repo: string;
      op: 'merge' | 'rebase' | 'cherry-pick';
      files: { path: string; kind: ConflictKind }[];
      /** o que fica em cima dos marcadores (<<<<<<<) e embaixo (>>>>>>>) */
      ours: { label: string; hash: Hash };
      theirs: { label: string; hash: Hash };
    }
  | { type: 'op-started'; repo: string; op: 'merge' | 'rebase' | 'cherry-pick' }
  | { type: 'op-finished'; repo: string; op: 'merge' | 'rebase' | 'cherry-pick' }
  | { type: 'op-aborted'; repo: string; op: 'merge' | 'rebase' | 'cherry-pick' }
  | { type: 'objects-transferred'; from: string; to: string; hashes: Hash[]; via: 'clone' | 'fetch' | 'push' }
  | {
      type: 'push';
      from: string;
      to: string;
      refs: { ref: string; old: Hash | null; new: Hash | null; result: PushRefResult }[];
    }
  | { type: 'fetch'; from: string; to: string; refs: { ref: string; old: Hash | null; new: Hash | null }[] }
  /** erro de uso com valor didático (ex.: pull com branches divergentes) */
  | { type: 'refused'; repo: string; code: RefusalCode; paths?: string[] };

export type RefusalCode =
  | 'dirty-worktree'
  | 'untracked-overwritten'
  | 'unmerged-files'
  | 'divergent-pull'
  | 'no-upstream'
  | 'op-in-progress'
  | 'branch-not-merged'
  | 'nothing-to-commit';
