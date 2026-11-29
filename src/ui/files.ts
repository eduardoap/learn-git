// Arquivos do PC de cada pessoa: status, visualização com conflitos destacados,
// botões para resolver cada bloco e um editor simples.

import type { User, World } from '../engine';
import { getCommit, workStatus } from '../engine';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

type Segment =
  | { kind: 'text'; lines: string[] }
  | {
      kind: 'conflict';
      ours: string[];
      theirs: string[];
      oursLabel: string;
      theirsLabel: string;
      raw: string[];
    };

export function parseConflicts(content: string): Segment[] {
  const lines = content.replace(/\n$/, '').split('\n');
  const out: Segment[] = [];
  let text: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith('<<<<<<< ')) {
      const end = lines.findIndex((x, j) => j > i && x.startsWith('>>>>>>> '));
      const mid = lines.findIndex((x, j) => j > i && x === '=======');
      if (end > 0 && mid > i && mid < end) {
        if (text.length) out.push({ kind: 'text', lines: text });
        text = [];
        out.push({
          kind: 'conflict',
          ours: lines.slice(i + 1, mid),
          theirs: lines.slice(mid + 1, end),
          oursLabel: l.slice(8),
          theirsLabel: lines[end]!.slice(8),
          raw: lines.slice(i, end + 1),
        });
        i = end;
        continue;
      }
    }
    text.push(l);
  }
  if (text.length) out.push({ kind: 'text', lines: text });
  return out;
}

const join = (segs: Segment[]) =>
  segs.flatMap((s) => (s.kind === 'text' ? s.lines : s.raw)).join('\n') + '\n';

export class FilesPanel {
  private userId = 'ana';
  private path: string | null = null;
  private editing = false;

  constructor(
    private host: HTMLElement,
    private world: () => World,
    private onChange: (userId: string) => void,
  ) {}

  show(userId: string, path?: string, edit = false) {
    this.userId = userId;
    if (path !== undefined) this.path = path;
    this.editing = edit;
    this.render();
  }

  get currentUser() {
    return this.userId;
  }

  render() {
    const world = this.world();
    const user = world.user(this.userId);
    const users = world.users();
    const tabs = users
      .map(
        (u) =>
          `<button type="button" role="tab" data-user="${u.id}" aria-selected="${u.id === this.userId}">${esc(u.name)}</button>`,
      )
      .join('');
    this.host.innerHTML = `
      <header><h2>Arquivos</h2><div class="tabs" role="tablist">${tabs}</div></header>
      <div class="files">${user.repo ? this.listHtml(user) + this.viewHtml(user) : `<div class="xempty" style="padding:16px">O PC ${user.id === 'ana' ? 'da' : 'do'} ${esc(user.name)} ainda não tem o projeto.</div>`}</div>`;
    this.host
      .querySelectorAll<HTMLButtonElement>('[data-user]')
      .forEach((b) => b.addEventListener('click', () => this.show(b.dataset.user!, undefined)));
    this.host
      .querySelectorAll<HTMLButtonElement>('[data-path]')
      .forEach((b) => b.addEventListener('click', () => this.show(this.userId, b.dataset.path!)));
    this.host
      .querySelector('[data-edit]')
      ?.addEventListener('click', () => this.show(this.userId, this.path ?? undefined, true));
    this.host
      .querySelector('[data-cancel]')
      ?.addEventListener('click', () => this.show(this.userId, this.path ?? undefined, false));
    this.host.querySelector('[data-save]')?.addEventListener('click', () => {
      const ta = this.host.querySelector<HTMLTextAreaElement>('textarea');
      if (!ta || !this.path) return;
      let v = ta.value;
      if (v && !v.endsWith('\n')) v += '\n';
      this.world().writeFile(this.userId, this.path, v);
      this.editing = false;
      this.onChange(this.userId);
    });
    this.host
      .querySelectorAll<HTMLButtonElement>('[data-resolve]')
      .forEach((b) =>
        b.addEventListener('click', () =>
          this.resolve(Number(b.dataset.block), b.dataset.resolve as 'ours' | 'theirs' | 'both'),
        ),
      );
  }

  private statusMap(user: User): Map<string, string> {
    const repo = user.repo!;
    const s = workStatus(repo);
    const m = new Map<string, string>();
    for (const u of s.unmerged) m.set(u.path, 'UU');
    for (const x of s.staged) m.set(x.path, x.kind === 'new file' ? 'A' : x.kind === 'deleted' ? 'D' : 'M');
    for (const x of s.unstaged) m.set(x.path, (m.get(x.path) ?? ' ') + (x.kind === 'deleted' ? 'D' : 'M'));
    for (const p of s.untracked) m.set(p, '??');
    return m;
  }

  private listHtml(user: User): string {
    const repo = user.repo!;
    const head = repo.head.kind === 'branch' ? repo.refs.get(repo.head.ref) : repo.head.hash;
    const headTree = head ? getCommit(repo, head).tree : {};
    const paths = [
      ...new Set([
        ...Object.keys(repo.worktree),
        ...Object.keys(repo.index),
        ...Object.keys(headTree),
        ...repo.conflicts.keys(),
      ]),
    ].sort();
    const st = this.statusMap(user);
    if (!this.path || !paths.includes(this.path))
      this.path = [...repo.conflicts.keys()][0] ?? paths[0] ?? null;
    const rows = paths
      .map((p) => {
        const s = (st.get(p) ?? '').trim();
        const cls =
          s === 'UU' ? 'U' : s === '??' ? 'Q' : s.includes('D') ? 'D' : s.includes('A') ? 'A' : s ? 'M' : '';
        return `<button type="button" data-path="${esc(p)}" aria-current="${p === this.path}"><span class="fst ${cls}">${esc(s)}</span>${esc(p)}</button>`;
      })
      .join('');
    return `<div class="flist">${rows || '<span class="xempty">sem arquivos</span>'}</div>`;
  }

  private viewHtml(user: User): string {
    const repo = user.repo!;
    const p = this.path;
    if (!p) return '<div class="fview"></div>';
    const content = repo.worktree[p];
    const conflicted = repo.conflicts.has(p);
    const note = conflicted
      ? 'em conflito: resolva e rode git add'
      : content === undefined
        ? 'apagado na cópia de trabalho'
        : repo.index[p] === undefined
          ? 'não rastreado'
          : repo.index[p] !== content
            ? 'modificado (fora do staging)'
            : '';
    const bar = `<div class="fbar"><span><b class="mono">${esc(p)}</b> <span class="note">${note}</span></span><span>${
      this.editing
        ? '<button type="button" data-cancel>Cancelar</button> <button type="button" class="primary" data-save>Salvar</button>'
        : content !== undefined
          ? '<button type="button" data-edit>Editar</button>'
          : ''
    }</span></div>`;
    if (content === undefined) return `<div class="fview">${bar}</div>`;
    if (this.editing)
      return `<div class="fview">${bar}<textarea class="editor" spellcheck="false" aria-label="Editar ${esc(p)}">${esc(content)}</textarea></div>`;

    // dono do HEAD em cada lado do conflito: no rebase, o HEAD é a base (a outra pessoa)
    const other = user.id === 'ana' ? 'bruno' : 'ana';
    const oursWho = repo.op?.kind === 'rebase' ? other : user.id;
    const theirsWho = oursWho === user.id ? other : user.id;
    const name = (id: string) => this.world().user(id).name;
    let n = 0;
    let block = 0;
    const html = parseConflicts(content)
      .map((seg) => {
        const line = (t: string, cls = '', note = '') =>
          `<div class="ln ${cls}"><span class="no">${++n}</span><span>${esc(t)}${note ? `   <span class="note" style="font-family:var(--f-ui);font-weight:400;color:var(--muted)">${note}</span>` : ''}</span></div>`;
        if (seg.kind === 'text') return seg.lines.map((l) => line(l)).join('');
        const b = block++;
        return (
          line(
            `<<<<<<< ${seg.oursLabel}`,
            'mk',
            `↓ versão ${oursWho === 'ana' ? 'da' : 'do'} ${name(oursWho)}`,
          ) +
          seg.ours.map((l) => line(l, `p-${oursWho}`)).join('') +
          line('=======', 'mk') +
          seg.theirs.map((l) => line(l, `p-${theirsWho}`)).join('') +
          line(
            `>>>>>>> ${seg.theirsLabel}`,
            'mk',
            `↑ versão ${theirsWho === 'ana' ? 'da' : 'do'} ${name(theirsWho)}`,
          ) +
          `<div class="resolve"><button type="button" data-block="${b}" data-resolve="ours">Manter a de cima (${esc(name(oursWho))})</button><button type="button" data-block="${b}" data-resolve="theirs">Manter a de baixo (${esc(name(theirsWho))})</button><button type="button" data-block="${b}" data-resolve="both">Manter as duas</button></div>`
        );
      })
      .join('');
    return `<div class="fview">${bar}<div class="code">${html}</div></div>`;
  }

  private resolve(index: number, how: 'ours' | 'theirs' | 'both') {
    const repo = this.world().user(this.userId).repo;
    if (!repo || !this.path) return;
    const segs = parseConflicts(repo.worktree[this.path] ?? '');
    let i = 0;
    const next = segs.map((s): Segment => {
      if (s.kind !== 'conflict') return s;
      if (i++ !== index) return s;
      return {
        kind: 'text',
        lines: how === 'ours' ? s.ours : how === 'theirs' ? s.theirs : [...s.ours, ...s.theirs],
      };
    });
    this.world().writeFile(this.userId, this.path, join(next));
    this.onChange(this.userId);
  }
}
