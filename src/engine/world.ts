// O mundo simulado: pessoas com seus PCs, remotos (GitLab) e um relógio.
// Toda interação passa por `run(usuário, linha)`, que devolve a saída do terminal
// e os eventos estruturados (para a UI animar e o módulo de explicações narrar).

import { GIT_COMMANDS, NO_REPO, runGit } from './commands';
import type { GitCtx } from './commands/context';
import type { GitEvent } from './events';
import { getCommit, isAncestor, makeCommit, mergeBase, reachable, short } from './graph';
import { mergeTrees } from './text';
import { GitError, createRepo } from './repo';
import { SHELL_COMMANDS, applyRedirect, parseLine, runShell } from './shell';
import type { ShellIO } from './shell';
import type { Files, Repo, User } from './types';

export interface RunResult {
  user: string;
  line: string;
  output: string;
  exitCode: number;
  events: GitEvent[];
  ui: ShellIO['ui'];
}

export interface MergeRequestResult {
  status: 'merged' | 'conflict' | 'up-to-date';
  hash?: string;
  conflicts: string[];
  events: GitEvent[];
  summary?: string;
}

export interface WorldState {
  now: number;
  users: Map<string, User>;
  remotes: Map<string, Repo>;
  urls: Map<string, string>;
}

/** 27/11/2026 22:40 -03:00, o dia em que o learn-git ganhou o primeiro commit */
export const DEFAULT_START = Date.UTC(2026, 10, 28, 1, 40, 0) / 1000;

export class World {
  private state: WorldState;
  private undoStack: WorldState[] = [];
  readonly history: RunResult[] = [];
  /** segundos que o relógio anda a cada comando */
  tick = 60;

  constructor(opts: { start?: number } = {}) {
    this.state = { now: opts.start ?? DEFAULT_START, users: new Map(), remotes: new Map(), urls: new Map() };
  }

  get now() {
    return this.state.now;
  }

  /** avança o relógio (ex.: "uma hora depois") */
  advance(seconds: number) {
    this.state.now += seconds;
  }

  addUser(id: string, name: string, email: string): User {
    const user: User = { id, name, email, repo: null };
    this.state.users.set(id, user);
    return user;
  }

  addRemote(id: string, url: string, opts: { protectedBranches?: string[] } = {}): Repo {
    const repo = createRepo(id, { bare: true });
    for (const b of opts.protectedBranches ?? []) repo.protectedBranches.add(b);
    this.state.remotes.set(id, repo);
    this.state.urls.set(url, id);
    return repo;
  }

  /**
   * Cria um commit direto no remoto, como se alguém já tivesse enviado o projeto.
   * Útil para o ponto de partida dos cenários.
   */
  seedRemote(
    id: string,
    files: Files,
    message: string,
    author: { name: string; email: string },
    branch = 'main',
  ) {
    const repo = this.remote(id);
    const parent = repo.refs.get(`refs/heads/${branch}`);
    const sig = { ...author, time: this.state.now };
    const c = makeCommit({
      tree: { ...files },
      parents: parent ? [parent] : [],
      message,
      author: sig,
      committer: sig,
    });
    repo.objects.set(c.hash, c);
    repo.refs.set(`refs/heads/${branch}`, c.hash);
    this.state.now += this.tick;
    return c;
  }

  user(id: string): User {
    const u = this.state.users.get(id);
    if (!u) throw new Error(`usuário desconhecido: ${id}`);
    return u;
  }

  remote(id: string): Repo {
    const r = this.state.remotes.get(id);
    if (!r) throw new Error(`remoto desconhecido: ${id}`);
    return r;
  }

  users(): User[] {
    return [...this.state.users.values()];
  }

  remotes(): Repo[] {
    return [...this.state.remotes.values()];
  }

  /** Grava um arquivo na cópia de trabalho (usado pelo editor da UI). */
  writeFile(userId: string, path: string, content: string) {
    const repo = this.user(userId).repo;
    if (!repo) throw new Error(`${userId} ainda não tem o projeto`);
    this.pushUndo();
    repo.worktree[path] = content;
  }

  /** Liga/desliga a proteção contra force push de uma branch no remoto (configuração do GitLab). */
  setProtected(remoteId: string, branch: string, on: boolean) {
    this.pushUndo();
    const repo = this.remote(remoteId);
    if (on) repo.protectedBranches.add(branch);
    else repo.protectedBranches.delete(branch);
  }

  // ---------------------------------------------------------------- merge requests (GitLab)

  /**
   * Botão "Merge" de um merge request no GitLab: o servidor cria o commit de merge
   * (método "merge commit", o padrão do GitLab) ou recusa por conflito.
   */
  mergeRequest(
    remoteId: string,
    opts: {
      source: string;
      target?: string;
      iid: number;
      title: string;
      by: { name: string; email: string };
      deleteSource?: boolean;
    },
  ): MergeRequestResult {
    const repo = this.remote(remoteId);
    const target = opts.target ?? 'main';
    const s = repo.refs.get(`refs/heads/${opts.source}`);
    const t = repo.refs.get(`refs/heads/${target}`);
    if (!s || !t) throw new Error(`branch inexistente no remoto: ${!s ? opts.source : target}`);
    const events: GitEvent[] = [];
    if (isAncestor(repo, s, t)) return { status: 'up-to-date', conflicts: [], events };

    const base = mergeBase(repo, s, t);
    const result = mergeTrees(
      base ? getCommit(repo, base).tree : {},
      getCommit(repo, t).tree,
      getCommit(repo, s).tree,
      {
        ours: target,
        theirs: opts.source,
      },
    );
    if (result.conflicts.length) {
      return { status: 'conflict', conflicts: result.conflicts.map((c) => c.path), events };
    }

    this.pushUndo();
    const sig = { ...opts.by, time: this.state.now };
    const project =
      [...this.state.urls]
        .find(([, id]) => id === remoteId)?.[0]
        .replace(/^[^:]+:/, '')
        .replace(/\.git$/, '') ?? remoteId;
    const message = `Merge branch '${opts.source}' into '${target}'\n\n${opts.title}\n\nSee merge request ${project}!${opts.iid}`;
    const c = makeCommit({ tree: result.index, parents: [t, s], message, author: sig, committer: sig });
    repo.objects.set(c.hash, c);
    repo.refs.set(`refs/heads/${target}`, c.hash);
    events.push({ type: 'commit-created', repo: repo.id, hash: c.hash, parents: c.parents, via: 'merge' });
    events.push({
      type: 'ref-moved',
      repo: repo.id,
      ref: `refs/heads/${target}`,
      from: t,
      to: c.hash,
      reason: `merge request !${opts.iid}`,
    });
    if (opts.deleteSource) {
      repo.refs.delete(`refs/heads/${opts.source}`);
      events.push({
        type: 'ref-moved',
        repo: repo.id,
        ref: `refs/heads/${opts.source}`,
        from: s,
        to: null,
        reason: 'source branch deleted',
      });
    }
    this.state.now += this.tick;
    return {
      status: 'merged',
      hash: c.hash,
      conflicts: [],
      events,
      summary: `Changes merged into ${target} with ${short(c.hash)}.`,
    };
  }

  // ---------------------------------------------------------------- undo / estado

  private pushUndo() {
    this.undoStack.push(structuredClone(this.state));
    if (this.undoStack.length > 200) this.undoStack.shift();
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  undo(): boolean {
    const prev = this.undoStack.pop();
    if (!prev) return false;
    this.state = prev;
    return true;
  }

  snapshot(): WorldState {
    return structuredClone(this.state);
  }

  restore(state: WorldState) {
    this.state = structuredClone(state);
  }

  // ---------------------------------------------------------------- execução

  private allRepos(): Repo[] {
    const list: Repo[] = [...this.state.remotes.values()];
    for (const u of this.state.users.values()) if (u.repo) list.push(u.repo);
    return list;
  }

  run(userId: string, line: string): RunResult {
    const user = this.user(userId);
    const trimmed = line.trim();
    const result: RunResult = { user: userId, line, output: '', exitCode: 0, events: [], ui: {} };
    if (!trimmed) return result;

    if (trimmed === 'undo') {
      result.output = this.undo() ? 'Último comando desfeito.' : 'Nada para desfazer.';
      return result;
    }

    this.pushUndo();
    const before = new Map<string, Snapshot>(
      this.allRepos().map((r) => [r.id, { reachable: reachable(r), objects: new Set(r.objects.keys()) }]),
    );
    const out: string[] = [];
    let exitCode = 0;

    let commands;
    try {
      commands = parseLine(trimmed);
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      this.undoStack.pop();
      return { ...result, output: e.output, exitCode: e.exitCode };
    }

    for (let i = 0; i < commands.length; i++) {
      const cmd = commands[i]!;
      const prev = commands[i - 1];
      if (prev?.then === '&&' && exitCode !== 0) continue;
      if (prev?.then === '||' && exitCode === 0) continue;
      exitCode = this.runOne(user, cmd.argv, cmd.redirect, out, result);
    }

    this.state.now += this.tick;
    this.emitOrphans(before, result.events);
    result.output = out.join('\n');
    result.exitCode = exitCode;
    this.history.push(result);
    return result;
  }

  private runOne(
    user: User,
    argv: string[],
    redirect: { op: '>' | '>>'; file: string } | undefined,
    out: string[],
    result: RunResult,
  ): number {
    const name = argv[0]!;
    try {
      if (name === 'git') {
        const sub = argv[1] ?? '';
        if (!user.repo && sub && GIT_COMMANDS[sub] && !NO_REPO.has(sub)) {
          throw new GitError('fatal: not a git repository (or any of the parent directories): .git');
        }
        let repo = user.repo;
        const fresh = !repo && (sub === 'clone' || sub === 'init');
        if (!repo) repo = createRepo(user.id);
        const ctx: GitCtx = {
          repo,
          user,
          now: this.state.now,
          out: [],
          events: result.events,
          lookupRemote: (url) => {
            const id = this.state.urls.get(url);
            return id ? (this.state.remotes.get(id) ?? null) : null;
          },
        };
        try {
          runGit(ctx, argv.slice(1));
        } finally {
          if (redirect && user.repo) applyRedirect(user.repo.worktree, redirect, ctx.out);
          else out.push(...ctx.out);
        }
        if (fresh) {
          if (sub === 'init' && user.repo) {
            // reinit não faz nada no simulador
          } else user.repo = repo;
        }
        return ctx.exitCode ?? 0;
      }
      if (!SHELL_COMMANDS.includes(name)) throw new GitError(`bash: ${name}: command not found`, 127);
      const io: ShellIO = { out, stdout: [], ui: result.ui };
      const files = user.repo ? user.repo.worktree : null;
      runShell(argv, files, io, user.repo ? `/home/${user.id}/site` : `/home/${user.id}`);
      if (redirect) {
        if (!files) throw new GitError(`bash: ${redirect.file}: este PC ainda não tem o projeto`, 1);
        applyRedirect(files, redirect, io.stdout);
      } else out.push(...io.stdout.filter((l) => l !== '\u0000nonl'));
      return io.exitCode ?? 0;
    } catch (e) {
      if (!(e instanceof GitError)) throw e;
      out.push(e.output);
      return e.exitCode;
    }
  }

  private emitOrphans(before: Map<string, Snapshot>, events: GitEvent[]) {
    for (const repo of this.allRepos()) {
      const prev = before.get(repo.id);
      if (!prev) continue;
      const now = reachable(repo);
      const orphaned = [...prev.reachable].filter((h) => !now.has(h) && repo.objects.has(h));
      // recuperado: já existia, estava órfão e voltou a ser alcançável (não conta commit novo ou recém-baixado)
      const recovered = [...now].filter((h) => prev.objects.has(h) && !prev.reachable.has(h));
      if (orphaned.length) events.push({ type: 'orphaned', repo: repo.id, hashes: orphaned });
      if (recovered.length) events.push({ type: 'recovered', repo: repo.id, hashes: recovered });
    }
  }
}

interface Snapshot {
  reachable: Set<string>;
  objects: Set<string>;
}
