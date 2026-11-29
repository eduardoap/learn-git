// Os 5 cenários dos protótipos (docs/prototypes/git-equipe.html), agora como roteiros
// de comandos reais. O motor calcula todos os estados; nada aqui é escrito à mão.

import { describe, expect, it } from 'vitest';
import { getCommit, isAncestor, short } from '../src/engine';
import {
  URL,
  eventsOf,
  expectOutput,
  firstParentChain,
  msgOf,
  orphanMessages,
  ref,
  repoOf,
  sh,
  team,
} from './helpers';

const CONFIG = (porta: number) => `app: loja\nporta: ${porta}\ndebug: false\n`;

function cloned(opts: Parameters<typeof team>[0] = {}) {
  const w = team(opts);
  sh(w, 'ana', `git clone ${URL}`);
  sh(w, 'bruno', `git clone ${URL}`);
  return w;
}

describe('cenário 1 · push recusado sem conflito', () => {
  it('fetch + merge resolve sozinho e todos terminam iguais', () => {
    const w = cloned();
    const ana = repoOf(w, 'ana');
    const bruno = repoOf(w, 'bruno');
    const gitlab = w.remote('gitlab');

    sh(
      w,
      'ana',
      'echo "<form>login</form>" > login.html && git add login.html && git commit -m "Ana: adiciona login.html"',
    );
    sh(
      w,
      'bruno',
      'echo "body { margin: 0 }" > estilo.css && git add estilo.css && git commit -m "Bruno: adiciona estilo.css"',
    );
    expect(ref(ana, 'origin/main')).toBe(ref(bruno, 'origin/main'));

    const push1 = sh(w, 'ana', 'git push');
    expectOutput(push1, `To ${URL}`, 'main -> main');
    expect(eventsOf(push1, 'push')[0]?.refs[0]?.result).toBe('ok');
    expect(gitlab.refs.get('refs/heads/main')).toBe(ref(ana, 'main'));

    const push2 = sh(w, 'bruno', 'git push', 1);
    expectOutput(
      push2,
      ' ! [rejected]        main -> main (fetch first)',
      "error: failed to push some refs to 'git@gitlab.com:time/site.git'",
    );
    expect(eventsOf(push2, 'push')[0]?.refs[0]?.result).toBe('rejected-fetch-first');

    const fetch = sh(w, 'bruno', 'git fetch');
    expectOutput(fetch, 'From gitlab.com:time/site', 'main       -> origin/main');
    expect(ref(bruno, 'main')).not.toBe(ref(bruno, 'origin/main'));
    expectOutput(
      sh(w, 'bruno', 'git status'),
      "Your branch and 'origin/main' have diverged,",
      'and have 1 and 1 different commits each',
    );

    const merge = sh(w, 'bruno', 'git merge origin/main');
    expectOutput(merge, "Merge made by the 'ort' strategy.", 'login.html | 1 +');
    const m1 = getCommit(bruno, ref(bruno, 'main')!);
    expect(m1.parents).toHaveLength(2);
    expect(m1.message).toBe("Merge remote-tracking branch 'origin/main'");

    expect(eventsOf(sh(w, 'bruno', 'git push'), 'push')[0]?.refs[0]?.result).toBe('ok');
    const pull = sh(w, 'ana', 'git pull');
    expectOutput(pull, 'Fast-forward', 'estilo.css | 1 +');
    expect(ref(ana, 'main')).toBe(gitlab.refs.get('refs/heads/main'));
    expect(ref(bruno, 'main')).toBe(gitlab.refs.get('refs/heads/main'));
  });
});

describe('cenário 2 · conflito com pull (merge)', () => {
  function upToConflict() {
    const w = cloned();
    sh(
      w,
      'ana',
      'sed -i \'s/porta: 3000/porta: 8080/\' config.yml && git commit -am "Ana: muda porta para 8080" && git push',
    );
    sh(
      w,
      'bruno',
      'sed -i \'s/porta: 3000/porta: 5000/\' config.yml && git commit -am "Bruno: muda porta para 5000"',
    );
    sh(w, 'bruno', 'git push', 1);
    return w;
  }

  it('git pull sem escolher estratégia é recusado no Git atual', () => {
    const w = upToConflict();
    const r = sh(w, 'bruno', 'git pull', 128);
    expectOutput(
      r,
      'hint: You have divergent branches and need to specify how to reconcile them.',
      'fatal: Need to specify how to reconcile divergent branches.',
    );
    expect(eventsOf(r, 'refused')[0]?.code).toBe('divergent-pull');
  });

  it('pull --no-rebase para no conflito, Bruno resolve e todos convergem', () => {
    const w = upToConflict();
    const bruno = repoOf(w, 'bruno');
    const ana = repoOf(w, 'ana');
    const a1 = ref(ana, 'main')!;

    const pull = sh(w, 'bruno', 'git pull --no-rebase', 1);
    expectOutput(
      pull,
      'Auto-merging config.yml',
      'CONFLICT (content): Merge conflict in config.yml',
      'Automatic merge failed; fix conflicts and then commit the result.',
    );
    expect(bruno.worktree['config.yml']).toBe(
      `app: loja\n<<<<<<< HEAD\nporta: 5000\n=======\nporta: 8080\n>>>>>>> ${a1}\ndebug: false\n`,
    );
    expect(bruno.special.get('MERGE_HEAD')).toBe(a1);
    expect(msgOf(bruno, ref(bruno, 'main'))).toBe('Bruno: muda porta para 5000');

    const conflict = eventsOf(pull, 'conflict')[0]!;
    expect(conflict.op).toBe('merge');
    expect(conflict.files).toEqual([{ path: 'config.yml', kind: 'content' }]);
    expect(conflict.ours.label).toBe('HEAD');

    expectOutput(sh(w, 'bruno', 'git status'), 'You have unmerged paths.', 'both modified:   config.yml');
    expectOutput(
      sh(w, 'bruno', 'git commit -m tentativa', 128),
      'Committing is not possible because you have unmerged files.',
    );

    w.writeFile('bruno', 'config.yml', CONFIG(8080));
    sh(w, 'bruno', 'git add config.yml');
    expectOutput(sh(w, 'bruno', 'git status'), 'All conflicts fixed but you are still merging.');
    const done = sh(w, 'bruno', 'git commit');
    expectOutput(done, "Merge branch 'main' of gitlab.com:time/site");
    expect(getCommit(bruno, ref(bruno, 'main')!).parents).toHaveLength(2);
    expect(bruno.op).toBeNull();

    sh(w, 'bruno', 'git push');
    sh(w, 'ana', 'git pull');
    expect(ana.worktree['config.yml']).toBe(CONFIG(8080));
    expect(ref(ana, 'main')).toBe(ref(bruno, 'main'));
  });

  it('merge --abort volta tudo para antes do pull', () => {
    const w = upToConflict();
    const bruno = repoOf(w, 'bruno');
    sh(w, 'bruno', 'git pull --no-rebase', 1);
    sh(w, 'bruno', 'git merge --abort');
    expect(bruno.worktree['config.yml']).toBe(CONFIG(5000));
    expect(bruno.op).toBeNull();
    expect(bruno.special.has('MERGE_HEAD')).toBe(false);
  });
});

describe('cenário 3 · mesmo conflito com pull --rebase', () => {
  it('ours/theirs invertidos, histórico linear e push sem --force', () => {
    const w = cloned();
    const bruno = repoOf(w, 'bruno');
    const ana = repoOf(w, 'ana');
    sh(
      w,
      'ana',
      'sed -i \'s/porta: 3000/porta: 8080/\' config.yml && git commit -am "Ana: muda porta para 8080" && git push',
    );
    sh(
      w,
      'bruno',
      'sed -i \'s/porta: 3000/porta: 5000/\' config.yml && git commit -am "Bruno: muda porta para 5000"',
    );
    const b1 = ref(bruno, 'main')!;
    sh(w, 'bruno', 'git push', 1);

    const r = sh(w, 'bruno', 'git pull --rebase', 1);
    expectOutput(
      r,
      'CONFLICT (content): Merge conflict in config.yml',
      `error: could not apply ${short(b1)}... Bruno: muda porta para 5000`,
      'git rebase --continue',
    );
    // no rebase, HEAD é a base nova (a versão da Ana) e o commit do Bruno vem embaixo
    expect(bruno.worktree['config.yml']).toBe(
      `app: loja\n<<<<<<< HEAD\nporta: 8080\n=======\nporta: 5000\n>>>>>>> ${short(b1)} (Bruno: muda porta para 5000)\ndebug: false\n`,
    );
    expect(bruno.head.kind).toBe('detached');
    expect(eventsOf(r, 'conflict')[0]?.op).toBe('rebase');
    expectOutput(
      sh(w, 'bruno', 'git status'),
      `interactive rebase in progress; onto ${short(ref(ana, 'main')!)}`,
      "You are currently rebasing branch 'main'",
    );

    expectOutput(sh(w, 'bruno', 'git rebase --continue', 1), 'You must edit all merge conflicts');
    sh(
      w,
      'bruno',
      `echo "app: loja" > config.yml && echo "porta: 5000" >> config.yml && echo "debug: false" >> config.yml`,
    );
    sh(w, 'bruno', 'git add config.yml');
    const cont = sh(w, 'bruno', 'git rebase --continue');
    expectOutput(cont, 'Successfully rebased and updated refs/heads/main.');
    expect(eventsOf(cont, 'orphaned')[0]?.hashes).toContain(b1);

    const b1copy = ref(bruno, 'main')!;
    expect(b1copy).not.toBe(b1);
    expect(firstParentChain(bruno, b1copy)).toEqual([
      'Bruno: muda porta para 5000',
      'Ana: muda porta para 8080',
      'Projeto inicial',
    ]);

    const push = sh(w, 'bruno', 'git push');
    expect(eventsOf(push, 'push')[0]?.refs[0]?.result).toBe('ok');
    sh(w, 'ana', 'git pull');
    expect(ana.worktree['config.yml']).toBe(CONFIG(5000));
  });

  it('rebase --abort devolve a branch como estava', () => {
    const w = cloned();
    const bruno = repoOf(w, 'bruno');
    sh(w, 'ana', "sed -i 's/3000/8080/' config.yml && git commit -am ana && git push");
    sh(w, 'bruno', "sed -i 's/3000/5000/' config.yml && git commit -am bruno");
    const b1 = ref(bruno, 'main');
    sh(w, 'bruno', 'git pull --rebase', 1);
    sh(w, 'bruno', 'git rebase --abort');
    expect(ref(bruno, 'main')).toBe(b1);
    expect(bruno.head).toEqual({ kind: 'branch', ref: 'refs/heads/main' });
    expect(bruno.worktree['config.yml']).toBe(CONFIG(5000));
  });
});

describe('cenário 4 · force push', () => {
  function setup(opts: Parameters<typeof team>[0] = {}) {
    const w = cloned(opts);
    sh(
      w,
      'bruno',
      'echo "login" > rotas.js && git add . && git commit -m "Bruno: cria rota /login" && git push',
    );
    sh(w, 'ana', 'git pull');
    sh(
      w,
      'ana',
      'echo "Entrar" > botao.txt && git add . && git commit -m "Ana: corrige texto do botão" && git push',
    );
    sh(
      w,
      'bruno',
      'echo "logout" >> rotas.js && git add . && git commit --amend -m "Bruno: cria rotas /login e /logout"',
    );
    return w;
  }

  it('amend de commit já enviado: o push normal é recusado', () => {
    const w = setup();
    const bruno = repoOf(w, 'bruno');
    // o B1 original não fica órfão: origin/main ainda aponta para ele
    expect(orphanMessages(bruno)).toEqual([]);
    expectOutput(sh(w, 'bruno', 'git push', 1), '(fetch first)');
  });

  it('push --force apaga o commit da Ana do main remoto', () => {
    const w = setup();
    const ana = repoOf(w, 'ana');
    const a1 = ref(ana, 'main')!;
    const r = sh(w, 'bruno', 'git push --force');
    expectOutput(r, '(forced update)');
    expect(eventsOf(r, 'push')[0]?.refs[0]?.result).toBe('forced');
    const orphanedOnServer = eventsOf(r, 'orphaned').find((e) => e.repo === 'gitlab');
    expect(orphanedOnServer?.hashes).toContain(a1);

    // para a Ana, o pull tenta juntar B1 e B1' (a mesma mudança, reescrita):
    // os dois criaram rotas.js a partir de C1, então vira conflito add/add
    const pull = sh(w, 'ana', 'git pull --no-rebase', 1);
    expectOutput(pull, '(forced update)', 'CONFLICT (add/add): Merge conflict in rotas.js');
    expect(ana.worktree['rotas.js']).toBe(
      `login\n<<<<<<< HEAD\n=======\nlogout\n>>>>>>> ${ref(ana, 'origin/main')}\n`,
    );

    // ela resolve e o merge traz de volta o B1 que o Bruno quis apagar
    w.writeFile('ana', 'rotas.js', 'login\nlogout\n');
    sh(w, 'ana', 'git add rotas.js && git commit');
    const main = getCommit(ana, ref(ana, 'main')!);
    expect(main.parents).toHaveLength(2);
    expect(isAncestor(ana, a1, main.hash)).toBe(true);
    expect(firstParentChain(ana, main.hash)).toContain('Bruno: cria rota /login');
  });

  it('--force-with-lease recusa porque o remoto andou', () => {
    const w = setup();
    const r = sh(w, 'bruno', 'git push --force-with-lease', 1);
    expectOutput(r, ' ! [rejected]        main -> main (stale info)');
    expect(eventsOf(r, 'push')[0]?.refs[0]?.result).toBe('rejected-stale');
  });

  it('…mas um fetch antes desarma a proteção do --force-with-lease', () => {
    const w = setup();
    sh(w, 'bruno', 'git fetch');
    expect(eventsOf(sh(w, 'bruno', 'git push --force-with-lease'), 'push')[0]?.refs[0]?.result).toBe(
      'forced',
    );
  });

  it('branch protegida no GitLab bloqueia o force push', () => {
    const w = setup({ protectedMain: true });
    const r = sh(w, 'bruno', 'git push --force', 1);
    expectOutput(
      r,
      'remote: GitLab: You are not allowed to force push code to a protected branch on this project.',
      '[remote rejected] main -> main (pre-receive hook declined)',
    );
  });
});

describe('cenário 5 · merge request com conflito', () => {
  it('o segundo MR conflita, Bruno traz a main para a branch e o MR destrava', () => {
    const w = team({ files: { 'index.html': '<header>\n  <h1>Loja do Bairro</h1>\n</header>\n' } });
    sh(w, 'ana', `git clone ${URL}`);
    sh(w, 'bruno', `git clone ${URL}`);
    const bruno = repoOf(w, 'bruno');
    const gitlab = w.remote('gitlab');

    sh(w, 'ana', 'git switch -c feat-ana');
    sh(
      w,
      'ana',
      'sed -i \'s/Loja do Bairro/Loja do Bairro · Ofertas da semana/\' index.html && git commit -am "Ana: título com ofertas"',
    );
    const pushAna = sh(w, 'ana', 'git push -u origin feat-ana');
    expectOutput(
      pushAna,
      'remote: To create a merge request for feat-ana, visit:',
      'merge_requests/new?merge_request%5Bsource_branch%5D=feat-ana',
      ' * [new branch]      feat-ana -> feat-ana',
      "branch 'feat-ana' set up to track 'origin/feat-ana'.",
    );

    sh(w, 'bruno', 'git switch -c feat-bruno');
    sh(
      w,
      'bruno',
      `sed -i 's|Loja do Bairro|Loja do Bairro <img src="logo.svg">|' index.html && git commit -am "Bruno: título com logo"`,
    );
    sh(w, 'bruno', 'git push -u origin feat-bruno');

    const mr12 = w.mergeRequest('gitlab', {
      source: 'feat-ana',
      iid: 12,
      title: 'Ana: título com ofertas',
      by: { name: 'Ana', email: 'ana@time.dev' },
      deleteSource: true,
    });
    expect(mr12.status).toBe('merged');
    expect(getCommit(gitlab, mr12.hash!).message).toContain('See merge request time/site!12');
    expect(gitlab.refs.has('refs/heads/feat-ana')).toBe(false);

    const mr13 = w.mergeRequest('gitlab', {
      source: 'feat-bruno',
      iid: 13,
      title: 'Bruno: título com logo',
      by: { name: 'Bruno', email: 'bruno@time.dev' },
    });
    expect(mr13).toMatchObject({ status: 'conflict', conflicts: ['index.html'] });

    sh(w, 'bruno', 'git fetch');
    const merge = sh(w, 'bruno', 'git merge origin/main', 1);
    expectOutput(merge, 'CONFLICT (content): Merge conflict in index.html');
    expect(bruno.worktree['index.html']).toContain('>>>>>>> origin/main');

    w.writeFile(
      'bruno',
      'index.html',
      '<header>\n  <h1>Loja do Bairro · Ofertas da semana <img src="logo.svg"></h1>\n</header>\n',
    );
    sh(w, 'bruno', 'git add index.html');
    expectOutput(sh(w, 'bruno', 'git commit'), "Merge remote-tracking branch 'origin/main' into feat-bruno");
    sh(w, 'bruno', 'git push');

    const retry = w.mergeRequest('gitlab', {
      source: 'feat-bruno',
      iid: 13,
      title: 'Bruno: título com logo',
      by: { name: 'Bruno', email: 'bruno@time.dev' },
      deleteSource: true,
    });
    expect(retry.status).toBe('merged');
    const final = getCommit(gitlab, gitlab.refs.get('refs/heads/main')!);
    expect(final.tree['index.html']).toContain('Ofertas da semana <img src="logo.svg">');

    // depois do MR, os dois atualizam a main local
    sh(w, 'ana', 'git switch main && git pull');
    expect(repoOf(w, 'ana').worktree['index.html']).toBe(final.tree['index.html']);
    // a Ana nunca viu a feat-bruno (foi criada e apagada entre os fetches dela);
    // só a origin/feat-ana sobra para o --prune limpar
    const prune = sh(w, 'ana', 'git fetch --prune');
    expect(prune.output).toBe(
      'From gitlab.com:time/site\n - [deleted]         (none)     -> origin/feat-ana',
    );
  });
});

describe('o "E se..." do cenário 1: reset --soft C1 e commitar de novo', () => {
  it('o commit refeito continua com C1 como pai e o push segue recusado', () => {
    const w = cloned();
    sh(
      w,
      'ana',
      'echo login > login.html && git add . && git commit -m "Ana: adiciona login.html" && git push',
    );
    sh(w, 'bruno', 'echo css > estilo.css && git add . && git commit -m "Bruno: adiciona estilo.css"');
    sh(w, 'bruno', 'git reset --soft HEAD~1 && git commit -m "Bruno: adiciona estilo.css"');
    expectOutput(sh(w, 'bruno', 'git push', 1), '(fetch first)');

    // o jeito certo: rebase em cima do origin/main
    sh(w, 'bruno', 'git pull --rebase');
    const bruno = repoOf(w, 'bruno');
    expect(firstParentChain(bruno, ref(bruno, 'main')!)).toEqual([
      'Bruno: adiciona estilo.css',
      'Ana: adiciona login.html',
      'Projeto inicial',
    ]);
    expect(eventsOf(sh(w, 'bruno', 'git push'), 'push')[0]?.refs[0]?.result).toBe('ok');
  });
});
