// Teste "golden": roda cada roteiro no motor E no Git real e compara.
//   npm run golden   (dentro do container, que tem git instalado)
// O que precisa bater: código de saída de cada passo, forma do grafo de cada ref
// (mensagens + estrutura de pais), HEAD e o conteúdo de todos os arquivos,
// inclusive os marcadores de conflito (com hashes normalizados).

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { World, getCommit } from '../src/engine';
import type { Hash, Repo } from '../src/engine';
import { GITLAB_URL, SCRIPTS } from '../src/scenarios/scripts';
import type { Script } from '../src/scenarios/scripts';

const enabled = process.env.GOLDEN === '1' && spawnSync('git', ['--version']).status === 0;
const USERS = { ana: ['Ana', 'ana@time.dev'], bruno: ['Bruno', 'bruno@time.dev'] } as const;

interface Snapshot {
  exits: number[];
  refs: Record<string, Record<string, string>>;
  heads: Record<string, string>;
  files: Record<string, Record<string, string>>;
}

const normalize = (s: string) =>
  s.replace(/\b[0-9a-f]{40}\b/g, '<hash>').replace(/\b[0-9a-f]{7}\b/g, '<hash>');

/** forma canônica de um commit: assunto + forma dos pais (independe do hash) */
function canonFactory(parentsOf: (h: string) => string[], subjectOf: (h: string) => string) {
  const memo = new Map<string, string>();
  const canon = (h: string): string => {
    if (memo.has(h)) return memo.get(h)!;
    const v = `${subjectOf(h)}(${parentsOf(h).map(canon).join(',')})`;
    memo.set(h, v);
    return v;
  };
  return canon;
}

// ---------------------------------------------------------------- motor

function runEngine(script: Script): Snapshot {
  const w = new World();
  for (const [id, [name, email]] of Object.entries(USERS)) w.addUser(id, name, email);
  w.addRemote('gitlab', GITLAB_URL);
  w.seedRemote('gitlab', script.seed, 'Projeto inicial', { name: 'Ana', email: 'ana@time.dev' });
  const exits: number[] = [];
  for (const step of script.steps) {
    if ('write' in step) w.writeFile(step.user, step.write.path, step.write.content);
    else exits.push(w.run(step.user, step.cmd.replace(/^GIT_EDITOR=true /, '')).exitCode);
  }
  const snap: Snapshot = { exits, refs: {}, heads: {}, files: {} };
  const repos: [string, Repo][] = [['gitlab', w.remote('gitlab')]];
  for (const u of w.users()) if (u.repo) repos.push([u.id, u.repo]);
  for (const [id, repo] of repos) {
    const canon = canonFactory(
      (h: Hash) => getCommit(repo, h).parents,
      (h: Hash) => getCommit(repo, h).message.split('\n')[0]!,
    );
    snap.refs[id] = Object.fromEntries(
      [...repo.refs].filter(([r]) => !r.startsWith('refs/tags/')).map(([r, h]) => [r, canon(h)]),
    );
    if (!repo.bare) {
      snap.heads[id] = repo.head.kind === 'branch' ? repo.head.ref : 'detached';
      snap.files[id] = Object.fromEntries(Object.entries(repo.worktree).map(([p, c]) => [p, normalize(c)]));
    }
  }
  return snap;
}

// ---------------------------------------------------------------- git real

const roots: string[] = [];

function runReal(script: Script): Snapshot {
  const root = mkdtempSync(join(tmpdir(), `golden-${script.id}-`));
  roots.push(root);
  const bare = join(root, 'gitlab.git');
  const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
    execFileSync('git', args, { cwd, env: { ...process.env, ...env }, stdio: 'pipe' }).toString();

  execFileSync('git', ['init', '--bare', '--initial-branch=main', bare], { stdio: 'pipe' });
  const seed = join(root, 'seed');
  mkdirSync(seed);
  git(seed, ['init', '--initial-branch=main']);
  for (const [p, c] of Object.entries(script.seed)) writeFileSync(join(seed, p), c);
  git(seed, ['add', '-A']);
  git(seed, ['-c', 'user.name=Ana', '-c', 'user.email=ana@time.dev', 'commit', '-m', 'Projeto inicial']);
  git(seed, ['push', bare, 'main']);

  const homes: Record<string, string> = {};
  for (const [id, [name, email]] of Object.entries(USERS)) {
    const home = join(root, id);
    mkdirSync(home);
    writeFileSync(
      join(home, '.gitconfig'),
      `[user]\n\tname = ${name}\n\temail = ${email}\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n` +
        `[url "${bare}"]\n\tinsteadOf = ${GITLAB_URL}\n`,
    );
    homes[id] = home;
  }

  let tick = 1_800_000_000;
  const exits: number[] = [];
  for (const step of script.steps) {
    const home = homes[step.user]!;
    const site = join(home, 'site');
    if ('write' in step) {
      writeFileSync(join(site, step.write.path), step.write.content);
      continue;
    }
    tick += 60;
    const date = `${tick} -0300`;
    const r = spawnSync('bash', ['-c', step.cmd], {
      cwd: statSafe(site) ? site : home,
      env: {
        ...process.env,
        HOME: home,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
        GIT_EDITOR: 'true',
        XDG_CONFIG_HOME: join(home, '.config'),
      },
    });
    exits.push(r.status ?? -1);
  }

  const snap: Snapshot = { exits, refs: {}, heads: {}, files: {} };
  const repos: [string, string][] = [['gitlab', bare]];
  for (const id of Object.keys(USERS))
    if (statSafe(join(homes[id]!, 'site'))) repos.push([id, join(homes[id]!, 'site')]);
  for (const [id, dir] of repos) {
    const env = { HOME: homes.ana! };
    const meta = new Map<string, { parents: string[]; subject: string }>();
    const lines = git(dir, ['log', '--all', '--format=%H%x00%P%x00%s'], env).trim();
    for (const l of lines ? lines.split('\n') : []) {
      const [h, p, s] = l.split('\0') as [string, string, string];
      meta.set(h, { parents: p ? p.split(' ') : [], subject: s });
    }
    // o insteadOf faz o Git real gravar o caminho local na mensagem de merge do pull
    const localUrl = bare.replace(/\.git$/, '');
    const canon = canonFactory(
      (h) => meta.get(h)!.parents,
      (h) => meta.get(h)!.subject.split(localUrl).join('gitlab.com:time/site'),
    );
    const refs = git(dir, ['for-each-ref', '--format=%(refname) %(objectname)'], env).trim();
    snap.refs[id] = Object.fromEntries(
      (refs ? refs.split('\n') : [])
        .map((l) => l.split(' ') as [string, string])
        .filter(([r]) => !r.startsWith('refs/tags/') && !r.endsWith('/HEAD'))
        .map(([r, h]) => [r, canon(h)]),
    );
    if (id !== 'gitlab') {
      const sym = spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: dir }).stdout.toString().trim();
      snap.heads[id] = sym || 'detached';
      snap.files[id] = readTree(dir);
    }
  }
  return snap;
}

function statSafe(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function readTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === '.git') continue;
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full).split('\\').join('/')] = normalize(readFileSync(full, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

describe.skipIf(!enabled)('golden: motor × Git real', () => {
  for (const script of SCRIPTS) {
    it(`${script.id} · ${script.title}`, () => {
      const real = runReal(script);
      const sim = runEngine(script);
      expect(sim.exits, 'códigos de saída').toEqual(real.exits);
      expect(sim.heads, 'HEAD').toEqual(real.heads);
      expect(sim.refs, 'grafo das refs').toEqual(real.refs);
      expect(sim.files, 'arquivos').toEqual(real.files);
    });
  }
});
