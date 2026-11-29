// Terminal de uma pessoa: histórico, Tab para completar, prompt no estilo do git-prompt.

import type { Repo, RunResult, User } from '../engine';
import { short } from '../engine';

const GIT_SUBCOMMANDS = [
  'add',
  'branch',
  'cat-file',
  'checkout',
  'cherry-pick',
  'clone',
  'commit',
  'config',
  'diff',
  'fetch',
  'init',
  'log',
  'merge',
  'pull',
  'push',
  'rebase',
  'reflog',
  'remote',
  'reset',
  'restore',
  'rev-parse',
  'revert',
  'rm',
  'show',
  'status',
  'switch',
];
const SHELL = ['git', 'ls', 'cat', 'echo', 'touch', 'rm', 'mv', 'sed', 'edit', 'clear', 'help', 'undo'];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function colorize(line: string): string {
  const e = esc(line);
  if (
    /^\s*!|^error|^fatal|CONFLICT|could not apply|\(stale info\)|forced update|^bash:|Aborting|not fully merged/.test(
      line,
    )
  )
    return `<span class="bad">${e}</span>`;
  if (/^hint:|^remote:|^\s+\(use |^Note:|^warning:/.test(line)) return `<span class="mut">${e}</span>`;
  if (
    /Fast-forward|Successfully|All conflicts fixed|all conflicts fixed|Switched to|up to date|Merge made/.test(
      line,
    )
  )
    return `<span class="good">${e}</span>`;
  if (/^Your branch (and|is behind|is ahead)|have diverged|^Changes|^Unmerged|^Untracked/.test(line))
    return `<span class="warn">${e}</span>`;
  return e;
}

export function promptFor(user: User): string {
  const repo = user.repo;
  const host = `${user.id}@pc-${user.id}`;
  if (!repo) return `${host} ~ $`;
  return `${host} ~/site (${branchState(repo)}) $`;
}

function branchState(repo: Repo): string {
  let b = repo.head.kind === 'branch' ? repo.head.ref.slice(11) : `(${short(repo.head.hash)}...)`;
  const op = repo.op;
  if (op?.kind === 'rebase') {
    b = op.headName ? op.headName.slice(11) : b;
    b += `|REBASE ${op.done}/${op.total}`;
  } else if (op?.kind === 'merge') b += '|MERGING';
  else if (op?.kind === 'cherry-pick') b += '|CHERRY-PICKING';
  return b;
}

export interface TerminalOptions {
  user: () => User;
  run: (line: string) => RunResult;
  tips: string[];
}

export class Terminal {
  private log: HTMLElement;
  private input: HTMLInputElement;
  private promptEl: HTMLElement;
  private tipsEl: HTMLElement;
  private history: string[] = [];
  private hIndex = 0;

  constructor(
    host: HTMLElement,
    private opts: TerminalOptions,
  ) {
    const u = opts.user();
    host.innerHTML = `
      <div class="th"><span>terminal · PC ${u.id === 'ana' ? 'da' : 'do'} ${esc(u.name)}</span><button type="button" data-clear>limpar</button></div>
      <div class="log" role="log" aria-live="polite"></div>
      <form autocomplete="off"><label class="pr" for="term-${u.id}"></label><input id="term-${u.id}" spellcheck="false" autocapitalize="off" aria-label="Comando de ${esc(u.name)}" /></form>
      <div class="tips"></div>`;
    this.log = host.querySelector('.log')!;
    this.input = host.querySelector('input')!;
    this.promptEl = host.querySelector('.pr')!;
    this.tipsEl = host.querySelector('.tips')!;
    host.querySelector('[data-clear]')!.addEventListener('click', () => this.clear());
    host.querySelector('form')!.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit(this.input.value);
    });
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    this.log.addEventListener('click', () => this.input.focus());
    this.setTips(opts.tips);
    this.refreshPrompt();
  }

  setTips(tips: string[]) {
    this.tipsEl.innerHTML = '';
    for (const t of tips) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = t;
      b.title = 'Clique para preencher; Enter para rodar';
      b.addEventListener('click', () => {
        this.input.value = t;
        this.input.focus();
      });
      this.tipsEl.appendChild(b);
    }
  }

  focus() {
    this.input.focus();
  }

  refreshPrompt() {
    this.promptEl.textContent = promptFor(this.opts.user());
  }

  clear() {
    this.log.innerHTML = '';
  }

  print(text: string, cls = '') {
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.innerHTML = text;
    this.log.appendChild(div);
    while (this.log.childElementCount > 600) this.log.firstElementChild?.remove();
    this.log.scrollTop = this.log.scrollHeight;
  }

  /** roda um comando como se tivesse sido digitado */
  submit(line: string) {
    const prompt = promptFor(this.opts.user());
    this.input.value = '';
    this.print(`<span class="pr">${esc(prompt)}</span> <span class="cmd">${esc(line)}</span>`);
    if (!line.trim()) return;
    this.history.push(line);
    this.hIndex = this.history.length;
    const r = this.opts.run(line);
    if (r.ui.clear) this.clear();
    if (r.output) this.print(r.output.split('\n').map(colorize).join('\n'));
    this.refreshPrompt();
  }

  private onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowUp' && this.history.length) {
      e.preventDefault();
      this.hIndex = Math.max(0, this.hIndex - 1);
      this.input.value = this.history[this.hIndex] ?? '';
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.hIndex = Math.min(this.history.length, this.hIndex + 1);
      this.input.value = this.history[this.hIndex] ?? '';
    } else if (e.key === 'Tab') {
      e.preventDefault();
      this.complete();
    } else if (e.key === 'l' && e.ctrlKey) {
      e.preventDefault();
      this.clear();
    }
  }

  private complete() {
    const value = this.input.value;
    const parts = value.split(/\s+/);
    const last = parts.at(-1) ?? '';
    const repo = this.opts.user().repo;
    let pool: string[];
    if (parts.length === 1) pool = SHELL;
    else if (parts[0] === 'git' && parts.length === 2) pool = GIT_SUBCOMMANDS;
    else {
      const branches = repo
        ? [...repo.refs.keys()].map((r) => r.replace(/^refs\/(heads|remotes|tags)\//, ''))
        : [];
      const files = repo ? Object.keys({ ...repo.worktree, ...repo.index }) : [];
      pool = [
        ...new Set([
          ...branches,
          ...files,
          'origin',
          'HEAD',
          'ORIG_HEAD',
          '--rebase',
          '--no-rebase',
          '--force-with-lease',
          '--abort',
          '--continue',
          '--hard',
          '--soft',
          '--oneline',
          '--graph',
          '--all',
        ]),
      ];
    }
    const matches = pool.filter((p) => p.startsWith(last));
    if (matches.length === 1) {
      parts[parts.length - 1] = matches[0]!;
      this.input.value = `${parts.join(' ')} `;
    } else if (matches.length > 1) {
      let prefix = matches[0]!;
      for (const m of matches) while (!m.startsWith(prefix)) prefix = prefix.slice(0, -1);
      if (prefix.length > last.length) {
        parts[parts.length - 1] = prefix;
        this.input.value = parts.join(' ');
      } else this.print(`<span class="mut">${esc(matches.join('  '))}</span>`);
    }
  }
}
