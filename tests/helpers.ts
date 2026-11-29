import { expect } from 'vitest';
import { World } from '../src/engine';
import type { GitEvent, Hash, Repo, RunResult } from '../src/engine';
import { getCommit, orphans, reachable, subject } from '../src/engine';

export const URL = 'git@gitlab.com:time/site.git';

/** Ana, Bruno e um GitLab com o commit inicial C1 (config.yml com porta 3000). */
export function team(opts: { protectedMain?: boolean; files?: Record<string, string> } = {}) {
  const world = new World();
  world.addUser('ana', 'Ana', 'ana@time.dev');
  world.addUser('bruno', 'Bruno', 'bruno@time.dev');
  world.addRemote('gitlab', URL, opts.protectedMain ? { protectedBranches: ['main'] } : {});
  world.seedRemote(
    'gitlab',
    opts.files ?? { 'config.yml': 'app: loja\nporta: 3000\ndebug: false\n' },
    'Projeto inicial',
    {
      name: 'Ana',
      email: 'ana@time.dev',
    },
  );
  return world;
}

/** Roda e exige sucesso (ou o código de saída esperado). */
export function sh(world: World, user: string, line: string, exitCode = 0): RunResult {
  const r = world.run(user, line);
  if (r.exitCode !== exitCode) {
    throw new Error(`"${line}" (${user}) saiu com ${r.exitCode}, esperado ${exitCode}:\n${r.output}`);
  }
  return r;
}

export const repoOf = (world: World, user: string): Repo => {
  const r = world.user(user).repo;
  if (!r) throw new Error(`${user} sem repo`);
  return r;
};

/** hash para onde uma ref aponta (refs/heads/x, refs/remotes/origin/x) */
export const ref = (repo: Repo, name: string): Hash | undefined =>
  repo.refs.get(
    name.startsWith('refs/') ? name : name.includes('/') ? `refs/remotes/${name}` : `refs/heads/${name}`,
  );

export const msgOf = (repo: Repo, hash: Hash | undefined) =>
  hash ? subject(getCommit(repo, hash)) : undefined;

/** Mensagens dos commits a partir de `start`, seguindo o primeiro pai. */
export function firstParentChain(repo: Repo, start: Hash): string[] {
  const out: string[] = [];
  let h: Hash | undefined = start;
  while (h) {
    const c = getCommit(repo, h);
    out.push(subject(c));
    h = c.parents[0];
  }
  return out;
}

export const orphanMessages = (repo: Repo) =>
  orphans(repo)
    .map((h) => subject(getCommit(repo, h)))
    .sort();

export const isReachable = (repo: Repo, hash: Hash) => reachable(repo).has(hash);

export function eventsOf<T extends GitEvent['type']>(
  r: RunResult,
  type: T,
): Extract<GitEvent, { type: T }>[] {
  return r.events.filter((e): e is Extract<GitEvent, { type: T }> => e.type === type);
}

export function expectOutput(r: RunResult, ...fragments: string[]) {
  for (const f of fragments) expect(r.output).toContain(f);
}
