import { describe, expect, it } from 'vitest';
import { World, getCommit, orphans } from '../src/engine';
import { eventsOf, expectOutput, firstParentChain, msgOf, orphanMessages, ref, repoOf, sh } from './helpers';

/** Um PC sozinho, com `git init`. */
function solo() {
  const world = new World();
  world.addUser('eu', 'Eduardo', 'eu@exemplo.dev');
  sh(world, 'eu', 'git init');
  return world;
}

describe('commit, log e status', () => {
  it('cria o commit inicial e mostra no log', () => {
    const w = solo();
    sh(w, 'eu', 'echo "# learn-git" > README.md');
    const st = sh(w, 'eu', 'git status');
    expectOutput(st, 'On branch main', 'No commits yet', 'Untracked files:', 'README.md');
    sh(w, 'eu', 'git add README.md');
    const c = sh(w, 'eu', 'git commit -m "Adiciona README.md"');
    expect(c.output).toMatch(/^\[main \(root-commit\) [0-9a-f]{7}\] Adiciona README.md/);
    expectOutput(c, '1 file changed, 1 insertion(+)', 'create mode 100644 README.md');
    expect(sh(w, 'eu', 'git log --oneline').output).toMatch(
      /^[0-9a-f]{7} \(HEAD -> main\) Adiciona README.md$/,
    );
    expectOutput(sh(w, 'eu', 'git status'), 'nothing to commit, working tree clean');
  });

  it('recusa commit sem mudanças e sem mensagem', () => {
    const w = solo();
    sh(w, 'eu', 'echo x > a && git add a && git commit -m um');
    expectOutput(sh(w, 'eu', 'git commit -m dois', 1), 'nothing to commit, working tree clean');
    sh(w, 'eu', 'echo y >> a');
    expectOutput(sh(w, 'eu', 'git commit -a', 1), 'Aborting commit due to empty commit message.');
  });

  it('commit -am grava mudanças em arquivos rastreados', () => {
    const w = solo();
    sh(w, 'eu', 'echo x > a && git add a && git commit -m um');
    sh(w, 'eu', 'echo y >> a');
    sh(w, 'eu', 'git commit -am dois');
    const repo = repoOf(w, 'eu');
    expect(getCommit(repo, ref(repo, 'main')!).tree.a).toBe('x\ny\n');
  });

  it('resolve HEAD~n, main^, hash curto e @{n}', () => {
    const w = solo();
    for (const n of ['um', 'dois', 'tres'])
      sh(w, 'eu', `echo ${n} > ${n} && git add . && git commit -m ${n}`);
    const repo = repoOf(w, 'eu');
    const show = (rev: string) => sh(w, 'eu', `git log -1 --oneline ${rev}`).output;
    expect(show('HEAD~2')).toContain(' um');
    expect(show('main^')).toContain(' dois');
    expect(show(ref(repo, 'main')!.slice(0, 7))).toContain(' tres');
    expect(show('HEAD@{1}')).toContain(' dois');
  });
});

describe('branch, switch e HEAD solto', () => {
  it('cria branch, troca e lista', () => {
    const w = solo();
    sh(w, 'eu', 'echo a > a && git add . && git commit -m base');
    expectOutput(sh(w, 'eu', 'git switch -c feature'), "Switched to a new branch 'feature'");
    expect(sh(w, 'eu', 'git branch').output).toBe('* feature\n  main');
    expectOutput(sh(w, 'eu', 'git checkout main'), "Switched to branch 'main'");
  });

  it('impede trocar de branch se mudanças locais seriam sobrescritas', () => {
    const w = solo();
    sh(w, 'eu', 'echo a > a && git add . && git commit -m base');
    sh(w, 'eu', 'git switch -c f && echo b > a && git commit -am muda');
    sh(w, 'eu', 'git switch main && echo local > a');
    expectOutput(sh(w, 'eu', 'git switch f', 1), 'would be overwritten by checkout', '\ta');
  });

  it('avisa sobre commits deixados para trás ao sair do HEAD solto', () => {
    const w = solo();
    sh(w, 'eu', 'echo a > a && git add . && git commit -m base');
    expectOutput(sh(w, 'eu', 'git switch --detach HEAD'), "You are in 'detached HEAD' state");
    sh(w, 'eu', 'echo b > b && git add . && git commit -m experimento');
    const r = sh(w, 'eu', 'git switch main');
    expectOutput(
      r,
      'Warning: you are leaving 1 commit behind',
      'experimento',
      'git branch <new-branch-name>',
    );
    expect(eventsOf(r, 'orphaned')[0]?.hashes).toHaveLength(1);
  });

  it('branch -d recusa branch não integrada; -D apaga e deixa órfão', () => {
    const w = solo();
    sh(w, 'eu', 'echo a > a && git add . && git commit -m base');
    sh(w, 'eu', 'git switch -c f && echo b > b && git add . && git commit -m so-na-f && git switch main');
    expectOutput(sh(w, 'eu', 'git branch -d f', 1), "the branch 'f' is not fully merged");
    const r = sh(w, 'eu', 'git branch -D f');
    expectOutput(r, 'Deleted branch f (was');
    expect(orphanMessages(repoOf(w, 'eu'))).toEqual(['so-na-f']);
  });
});

describe('a história do learn-git: rebase, órfãos e reset --hard', () => {
  function learnGit() {
    const w = solo();
    sh(w, 'eu', 'echo "# learn-git" > README.md && git add . && git commit -m "Adiciona README.md"');
    sh(w, 'eu', 'git checkout -b feature');
    sh(
      w,
      'eu',
      'echo teste > example.md && git add . && git commit -m "Criada branch feature e adiciona primeiro arquivo de teste nela"',
    );
    sh(w, 'eu', 'git checkout master || git checkout main');
    sh(
      w,
      'eu',
      'echo master > example-master.md && git add . && git commit -m "Adiciona primeiro arquivo na master, após criação"',
    );
    sh(w, 'eu', 'git checkout feature && echo mais >> example.md && git commit -am "Modifica example.md"');
    sh(
      w,
      'eu',
      'git checkout main && echo 2 >> example-master.md && git commit -am "Modifica example-master.md"',
    );
    sh(w, 'eu', 'echo 3 >> example-master.md && git commit -am "Modifica example-master.md"');
    sh(w, 'eu', 'git checkout feature && echo fim >> example.md && git commit -am "Modifica example.md"');
    return w;
  }

  it('rebase copia os 3 commits da feature e deixa os originais órfãos', () => {
    const w = learnGit();
    const repo = repoOf(w, 'eu');
    const before = ref(repo, 'feature')!;
    const r = sh(w, 'eu', 'git rebase main');
    expectOutput(r, 'Successfully rebased and updated refs/heads/feature.');

    // a feature agora é uma linha reta em cima da main
    expect(firstParentChain(repo, ref(repo, 'feature')!)).toEqual([
      'Modifica example.md',
      'Modifica example.md',
      'Criada branch feature e adiciona primeiro arquivo de teste nela',
      'Modifica example-master.md',
      'Modifica example-master.md',
      'Adiciona primeiro arquivo na master, após criação',
      'Adiciona README.md',
    ]);
    // os originais continuam no banco de objetos, sem nenhuma branch
    expect(orphans(repo)).toHaveLength(3);
    expect(eventsOf(r, 'orphaned')[0]?.hashes).toContain(before);
    expect(repo.special.get('ORIG_HEAD')).toBe(before);

    // cada cópia guarda a data de autoria e aponta para o original no evento
    const copies = eventsOf(r, 'commit-created').filter((e) => e.via === 'rebase');
    expect(copies).toHaveLength(3);
    for (const e of copies) {
      const copy = getCommit(repo, e.hash);
      const orig = getCommit(repo, e.copyOf!);
      expect(copy.author.time).toBe(orig.author.time);
      expect(copy.hash).not.toBe(orig.hash);
      expect(copy.parents[0]).not.toBe(orig.parents[0]);
    }

    // o reflog conta a história
    const log = sh(w, 'eu', 'git reflog').output.split('\n');
    expect(log[0]).toMatch(/HEAD@\{0\}: rebase \(finish\): returning to refs\/heads\/feature/);
    expect(log[1]).toMatch(/HEAD@\{1\}: rebase \(pick\): Modifica example.md/);
    expect(log[4]).toMatch(/HEAD@\{4\}: rebase \(start\): checkout main/);
  });

  it('reset --hard para o ORIG_HEAD inverte os papéis: as cópias viram órfãs', () => {
    const w = learnGit();
    const repo = repoOf(w, 'eu');
    const original = ref(repo, 'feature')!;
    sh(w, 'eu', 'git rebase main');
    const rebased = ref(repo, 'feature')!;

    const r = sh(w, 'eu', 'git reset --hard ORIG_HEAD');
    expectOutput(r, 'HEAD is now at');
    expect(ref(repo, 'feature')).toBe(original);
    expect(repo.special.get('ORIG_HEAD')).toBe(rebased);
    expect(eventsOf(r, 'orphaned')[0]?.hashes).toHaveLength(3);
    expect(eventsOf(r, 'recovered')[0]?.hashes).toHaveLength(3);

    // e dá para voltar pelo reflog
    sh(w, 'eu', 'git reset --hard HEAD@{1}');
    expect(ref(repo, 'feature')).toBe(rebased);
  });

  it('reset --soft, --mixed e --hard mexem em coisas diferentes', () => {
    const w = solo();
    sh(w, 'eu', 'echo a > a && git add . && git commit -m um');
    sh(w, 'eu', 'echo b >> a && git commit -am dois');
    const repo = repoOf(w, 'eu');

    sh(w, 'eu', 'git reset --soft HEAD~1');
    expect(msgOf(repo, ref(repo, 'main'))).toBe('um');
    expectOutput(sh(w, 'eu', 'git status'), 'Changes to be committed:', 'modified:   a');

    sh(w, 'eu', 'git commit -m dois && git reset HEAD~1');
    expectOutput(sh(w, 'eu', 'git status'), 'Changes not staged for commit:');
    expect(repo.worktree.a).toBe('a\nb\n');

    sh(w, 'eu', 'git reset --hard');
    expect(repo.worktree.a).toBe('a\n');
  });

  it('commit --amend cria um commit novo e deixa o antigo órfão', () => {
    const w = solo();
    sh(w, 'eu', 'echo a > a && git add . && git commit -m base');
    sh(w, 'eu', 'echo b > b && git add . && git commit -m "mensagem errada"');
    const r = sh(w, 'eu', 'git commit --amend -m "mensagem certa"');
    expectOutput(r, '] mensagem certa', ' Date: ');
    const repo = repoOf(w, 'eu');
    expect(orphanMessages(repo)).toEqual(['mensagem errada']);
    expect(eventsOf(r, 'commit-created')[0]?.via).toBe('amend');
  });
});
