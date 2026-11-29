// Roteiros de comandos dos cenários. São só dados: o motor os executa nos testes,
// o teste "golden" os executa também no Git real, e o modo guiado (fase 5) vai
// acrescentar a narração de cada passo.

export const GITLAB_URL = 'git@gitlab.com:time/site.git';

export type Step =
  | { user: string; cmd: string; exit?: number }
  /** editar um arquivo inteiro, como o editor da UI faz */
  | { user: string; write: { path: string; content: string } };

export interface Script {
  id: string;
  title: string;
  /** arquivos do commit inicial no GitLab ("Projeto inicial") */
  seed: Record<string, string>;
  steps: Step[];
}

const config = (porta: number) => `app: loja\nporta: ${porta}\ndebug: false\n`;
const clone = (user: string): Step => ({ user, cmd: `git clone ${GITLAB_URL}` });
const cfgSeed = { 'config.yml': config(3000) };

export const SCRIPTS: Script[] = [
  {
    id: 'push',
    title: 'Push recusado',
    seed: cfgSeed,
    steps: [
      clone('ana'),
      clone('bruno'),
      {
        user: 'ana',
        cmd: 'echo "<form>login</form>" > login.html && git add login.html && git commit -m "Ana: adiciona login.html"',
      },
      {
        user: 'bruno',
        cmd: 'echo "body { margin: 0 }" > estilo.css && git add estilo.css && git commit -m "Bruno: adiciona estilo.css"',
      },
      { user: 'ana', cmd: 'git push' },
      { user: 'bruno', cmd: 'git push', exit: 1 },
      { user: 'bruno', cmd: 'git fetch' },
      { user: 'bruno', cmd: 'git merge origin/main' },
      { user: 'bruno', cmd: 'git push' },
      { user: 'ana', cmd: 'git pull' },
    ],
  },
  {
    id: 'merge',
    title: 'Conflito com pull',
    seed: cfgSeed,
    steps: [
      clone('ana'),
      clone('bruno'),
      {
        user: 'ana',
        cmd: 'sed -i \'s/porta: 3000/porta: 8080/\' config.yml && git commit -am "Ana: muda porta para 8080"',
      },
      {
        user: 'bruno',
        cmd: 'sed -i \'s/porta: 3000/porta: 5000/\' config.yml && git commit -am "Bruno: muda porta para 5000"',
      },
      { user: 'ana', cmd: 'git push' },
      { user: 'bruno', cmd: 'git push', exit: 1 },
      { user: 'bruno', cmd: 'git pull', exit: 128 },
      { user: 'bruno', cmd: 'git pull --no-rebase', exit: 1 },
      { user: 'bruno', cmd: 'git commit -m tentativa', exit: 128 },
      { user: 'bruno', write: { path: 'config.yml', content: config(8080) } },
      { user: 'bruno', cmd: 'git add config.yml' },
      { user: 'bruno', cmd: 'git commit --no-edit' },
      { user: 'bruno', cmd: 'git push' },
      { user: 'ana', cmd: 'git pull' },
    ],
  },
  {
    id: 'rebase',
    title: 'Conflito com pull --rebase',
    seed: cfgSeed,
    steps: [
      clone('ana'),
      clone('bruno'),
      {
        user: 'ana',
        cmd: 'sed -i \'s/porta: 3000/porta: 8080/\' config.yml && git commit -am "Ana: muda porta para 8080" && git push',
      },
      {
        user: 'bruno',
        cmd: 'sed -i \'s/porta: 3000/porta: 5000/\' config.yml && git commit -am "Bruno: muda porta para 5000"',
      },
      { user: 'bruno', cmd: 'git push', exit: 1 },
      { user: 'bruno', cmd: 'git pull --rebase', exit: 1 },
      { user: 'bruno', cmd: 'git rebase --continue', exit: 1 },
      { user: 'bruno', write: { path: 'config.yml', content: config(5000) } },
      { user: 'bruno', cmd: 'git add config.yml' },
      { user: 'bruno', cmd: 'GIT_EDITOR=true git rebase --continue' },
      { user: 'bruno', cmd: 'git push' },
      { user: 'ana', cmd: 'git pull' },
    ],
  },
  {
    id: 'force',
    title: 'Force push',
    seed: cfgSeed,
    steps: [
      clone('ana'),
      clone('bruno'),
      {
        user: 'bruno',
        cmd: 'echo "login" > rotas.js && git add . && git commit -m "Bruno: cria rota /login" && git push',
      },
      { user: 'ana', cmd: 'git pull' },
      {
        user: 'ana',
        cmd: 'echo "Entrar" > botao.txt && git add . && git commit -m "Ana: corrige texto do botão" && git push',
      },
      {
        user: 'bruno',
        cmd: 'echo "logout" >> rotas.js && git add . && git commit --amend -m "Bruno: cria rotas /login e /logout"',
      },
      { user: 'bruno', cmd: 'git push', exit: 1 },
      { user: 'bruno', cmd: 'git push --force-with-lease', exit: 1 },
      { user: 'bruno', cmd: 'git push --force' },
      { user: 'ana', cmd: 'git pull --no-rebase', exit: 1 },
      { user: 'ana', write: { path: 'rotas.js', content: 'login\nlogout\n' } },
      { user: 'ana', cmd: 'git add rotas.js && git commit --no-edit' },
    ],
  },
  {
    id: 'branches',
    title: 'Branches, merge e reset no mesmo PC',
    seed: { 'README.md': '# learn-git\n' },
    steps: [
      clone('ana'),
      { user: 'ana', cmd: 'git switch -c feature' },
      { user: 'ana', cmd: 'echo teste > example.md && git add . && git commit -m "Criada branch feature"' },
      {
        user: 'ana',
        cmd: 'git switch main && echo m > example-master.md && git add . && git commit -m "Primeiro arquivo na main"',
      },
      {
        user: 'ana',
        cmd: 'git switch feature && echo mais >> example.md && git commit -am "Modifica example.md"',
      },
      { user: 'ana', cmd: 'git rebase main' },
      { user: 'ana', cmd: 'git reset --hard ORIG_HEAD' },
      { user: 'ana', cmd: 'git switch main && git merge feature -m "Merge feature"' },
      { user: 'ana', cmd: 'git branch -d feature' },
      {
        user: 'ana',
        cmd: 'git switch -c exp && echo x > x && git add . && git commit -m exp && git switch main',
      },
      { user: 'ana', cmd: 'git branch -d exp', exit: 1 },
      { user: 'ana', cmd: 'git cherry-pick exp' },
      { user: 'ana', cmd: 'git revert HEAD --no-edit' },
      { user: 'ana', cmd: 'git reset --soft HEAD~2 && git commit -m "junta tudo"' },
    ],
  },
];
