// Modelo de dados do motor. Tudo aqui é serializável com structuredClone
// (usado para "undo" e para salvar o estado do mundo).

export type Hash = string;

/** Snapshot de arquivos: caminho -> conteúdo completo (texto). */
export type Tree = Readonly<Record<string, string>>;
export type Files = Record<string, string>;

export interface Signature {
  name: string;
  email: string;
  /** segundos desde a época, no relógio simulado do mundo */
  time: number;
}

/** Um commit é imutável: o hash é calculado a partir de todos os outros campos. */
export interface Commit {
  hash: Hash;
  tree: Tree;
  treeHash: Hash;
  parents: Hash[];
  author: Signature;
  committer: Signature;
  message: string;
}

export type Head = { kind: 'branch'; ref: string } | { kind: 'detached'; hash: Hash };

export interface ReflogEntry {
  old: Hash | null;
  new: Hash;
  time: number;
  message: string;
}

export type ConflictKind = 'content' | 'add/add' | 'modify/delete' | 'delete/modify';

export interface Conflict {
  path: string;
  kind: ConflictKind;
  base?: string;
  ours?: string;
  theirs?: string;
}

export interface MergeOp {
  kind: 'merge';
  mergeHead: Hash;
  message: string;
  origHead: Hash;
}

export interface RebaseOp {
  kind: 'rebase';
  /** ref da branch sendo rebaseada (ex.: refs/heads/main), ou null se HEAD já estava solto */
  headName: string | null;
  onto: Hash;
  origHead: Hash;
  /** commits que ainda faltam reaplicar, na ordem */
  todo: Hash[];
  /** commit parado num conflito (aguardando --continue/--skip) */
  current: Hash | null;
  done: number;
  total: number;
}

export interface CherryPickOp {
  kind: 'cherry-pick';
  commit: Hash;
  origHead: Hash;
}

export type Operation = MergeOp | RebaseOp | CherryPickOp;

export interface RemoteConfig {
  name: string;
  url: string;
}

export interface BranchUpstream {
  remote: string;
  /** ref da branch no remoto, ex.: refs/heads/main */
  merge: string;
}

export interface Repo {
  id: string;
  bare: boolean;
  objects: Map<Hash, Commit>;
  /** refs/heads/*, refs/remotes/<remote>/*, refs/tags/* */
  refs: Map<string, Hash>;
  head: Head;
  /** ORIG_HEAD, MERGE_HEAD, CHERRY_PICK_HEAD, FETCH_HEAD */
  special: Map<string, Hash>;
  /** área de staging; caminhos em conflito ficam fora daqui até o `git add` */
  index: Files;
  worktree: Files;
  conflicts: Map<string, Conflict>;
  /** chave: "HEAD" ou o nome completo da ref */
  reflogs: Map<string, ReflogEntry[]>;
  remotes: Map<string, RemoteConfig>;
  /** chave: nome curto da branch local */
  upstreams: Map<string, BranchUpstream>;
  config: Map<string, string>;
  op: Operation | null;
  /** só em remotos: branches protegidas contra force push (como no GitLab) */
  protectedBranches: Set<string>;
}

export interface User {
  id: string;
  name: string;
  email: string;
  /** repositório no PC desta pessoa (null até o clone ou init) */
  repo: Repo | null;
}
