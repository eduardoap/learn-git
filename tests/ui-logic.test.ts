import { describe, expect, it } from 'vitest';
import { explain } from '../src/explain/explain';
import { layoutRepo } from '../src/ui/layout';
import { URL, repoOf, sh, team } from './helpers';

const names = { ana: 'Ana', bruno: 'Bruno', gitlab: 'GitLab' };

describe('layout do grafo', () => {
  it('põe o mais novo no topo e abre uma coluna para cada linha divergente', () => {
    const w = team();
    sh(w, 'ana', `git clone ${URL}`);
    sh(w, 'bruno', `git clone ${URL}`);
    sh(w, 'ana', 'echo a > a && git add . && git commit -m A1 && git push');
    sh(w, 'bruno', 'echo b > b && git add . && git commit -m B1 && git fetch');
    const layout = layoutRepo(repoOf(w, 'bruno'));
    expect(layout.nodes.map((n) => n.message)).toEqual(['B1', 'A1', 'Projeto inicial']);
    expect(layout.lanes).toBe(2);
    const [b1, a1, c1] = layout.nodes;
    expect(b1!.lane).not.toBe(a1!.lane);
    expect(c1!.lane).toBe(0);

    sh(w, 'bruno', 'git merge origin/main');
    const merged = layoutRepo(repoOf(w, 'bruno'));
    expect(merged.nodes[0]!.parents).toHaveLength(2);
    expect(merged.nodes[0]!.lane).toBe(0);
  });

  it('marca órfãos', () => {
    const w = team();
    sh(w, 'ana', `git clone ${URL}`);
    sh(w, 'ana', 'echo a > a && git add . && git commit -m errado && git reset --hard HEAD~1');
    const layout = layoutRepo(repoOf(w, 'ana'));
    expect(layout.nodes.find((n) => n.message === 'errado')?.orphan).toBe(true);
  });
});

describe('explicações', () => {
  it('explica push recusado, conflito invertido no rebase e órfãos', () => {
    const w = team();
    sh(w, 'ana', `git clone ${URL}`);
    sh(w, 'bruno', `git clone ${URL}`);
    sh(w, 'ana', "sed -i 's/3000/8080/' config.yml && git commit -am ana && git push");
    sh(w, 'bruno', "sed -i 's/3000/5000/' config.yml && git commit -am bruno");

    const push = explain(sh(w, 'bruno', 'git push', 1), names);
    expect(push[0]).toMatchObject({ tone: 'warn' });
    expect(push[0]!.text).toContain('Push recusado');

    const rebase = explain(sh(w, 'bruno', 'git pull --rebase', 1), names);
    expect(rebase.some((i) => i.text.startsWith('Conflito em `config.yml`'))).toBe(true);
    expect(rebase.some((i) => i.text.includes('inversão'))).toBe(true);

    w.writeFile('bruno', 'config.yml', 'app: loja\nporta: 5000\ndebug: false\n');
    const done = explain(sh(w, 'bruno', 'git add . && git rebase --continue'), names);
    expect(done.some((i) => i.text.includes('ficou órfão no PC do Bruno'))).toBe(true);
    expect(done.some((i) => i.text.startsWith('Rebase concluído'))).toBe(true);
  });

  it('explica o pull divergente', () => {
    const w = team();
    sh(w, 'ana', `git clone ${URL}`);
    sh(w, 'bruno', `git clone ${URL}`);
    sh(w, 'ana', 'echo a > a && git add . && git commit -m a && git push');
    sh(w, 'bruno', 'echo b > b && git add . && git commit -m b');
    const items = explain(sh(w, 'bruno', 'git pull', 128), names);
    expect(items[0]!.text).toContain('git pull --no-rebase');
  });
});
