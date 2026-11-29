// Modo livre: Ana | GitLab | Bruno, um terminal por pessoa, arquivos e explicações.

import { World, ancestors, getCommit, short, workStatus } from '../engine';
import type { GitEvent, Hash, Repo, RunResult } from '../engine';
import { explain } from '../explain/explain';
import type { ExplainItem } from '../explain/explain';
import { FilesPanel } from './files';
import { RepoGraph } from './graph';
import { flowsFrom, sendPacket } from './packets';
import { Terminal } from './terminal';

export const URL = 'git@gitlab.com:time/site.git';
const NAMES: Record<string, string> = { ana: 'Ana', bruno: 'Bruno', gitlab: 'GitLab' };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const md = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

function createWorld(): World {
  const w = new World();
  w.addUser('ana', 'Ana', 'ana@time.dev');
  w.addUser('bruno', 'Bruno', 'bruno@time.dev');
  w.addRemote('gitlab', URL);
  w.seedRemote(
    'gitlab',
    {
      'README.md': '# Loja do Bairro\n\nSite da loja.\n',
      'config.yml': 'app: loja\nporta: 3000\ndebug: false\n',
      'index.html': '<header>\n  <h1>Loja do Bairro</h1>\n</header>\n',
    },
    'Projeto inicial',
    { name: 'Ana', email: 'ana@time.dev' },
  );
  return w;
}

const colorOf = (author: string) =>
  author === 'Ana' ? 'var(--ana)' : author === 'Bruno' ? 'var(--bruno)' : 'var(--base)';

export function startApp(root: HTMLElement) {
  let world = createWorld();
  let mrCounter = 1;
  let lastUser: string | null = null;
  const copies = new Map<Hash, Hash>();

  root.innerHTML = `
  <div class="app">
    <div class="topbar">
      <h1>git-colab</h1>
      <p class="lede">Modo livre: digite comandos nos terminais da Ana e do Bruno e veja os três repositórios mudarem. O GitLab fica no meio.</p>
      <div class="actions">
        <button type="button" data-act="clone">Clonar nos dois PCs</button>
        <button type="button" data-act="undo">↶ Desfazer</button>
        <button type="button" data-act="reset">Recomeçar</button>
      </div>
    </div>
    <div class="legend">
      <span><i class="dot a"></i>commit da Ana</span><span><i class="dot b"></i>commit do Bruno</span>
      <span><i class="dot c"></i>projeto inicial / GitLab</span><span><i class="dot o"></i>órfão</span>
      <span><b class="lchip cur">main</b> branch atual (HEAD)</span><span><b class="lchip rt">origin/main</b> onde o remoto estava no último contato</span>
      <span>clique num commit para ver o objeto</span>
    </div>
    <section class="repos" aria-label="Repositórios">
      ${['ana', 'gitlab', 'bruno']
        .map(
          (id) => `
        <div class="col ${id}" data-col="${id}">
          <div class="colhead"><div><div class="nm"><i class="dot ${id === 'ana' ? 'a' : id === 'bruno' ? 'b' : 'c'}"></i>${id === 'gitlab' ? 'GitLab' : `PC ${id === 'ana' ? 'da Ana' : 'do Bruno'}`}</div><div class="sub"></div></div><span class="pill" hidden></span></div>
          <div class="graphbox"></div>
          <div class="inspect" hidden></div>
          ${id === 'gitlab' ? '<div class="gl"></div>' : `<div class="term" data-term="${id}"></div>`}
        </div>`,
        )
        .join('')}
    </section>
    <div class="bottom">
      <section class="card" data-files></section>
      <section class="card"><header><h2>O que aconteceu</h2><button type="button" data-act="clear-x">limpar</button></header><div class="explain" aria-live="polite"><p class="xempty">As explicações de cada comando aparecem aqui.</p></div></section>
    </div>
  </div>`;

  const q = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const cols: Record<string, HTMLElement> = {
    ana: q('[data-col=ana]'),
    gitlab: q('[data-col=gitlab]'),
    bruno: q('[data-col=bruno]'),
  };
  const reposEl = q('.repos');
  const explainEl = q('.explain');

  const graphs: Record<string, RepoGraph> = {};
  for (const id of ['ana', 'gitlab', 'bruno']) {
    graphs[id] = new RepoGraph(cols[id]!.querySelector('.graphbox')!, id as 'ana', {
      colorOf,
      onSelect: (hash) => {
        graphs[id]!.selected = graphs[id]!.selected === hash ? null : hash;
        renderRepo(id, new Set(), true);
      },
    });
  }

  const repoOf = (id: string): Repo | null =>
    id === 'gitlab' ? world.remote('gitlab') : world.user(id).repo;

  const terminals: Record<string, Terminal> = {};
  for (const id of ['ana', 'bruno']) {
    terminals[id] = new Terminal(q(`[data-term=${id}]`), {
      user: () => world.user(id),
      run: (line) => {
        const r = world.run(id, line);
        afterRun(id, r);
        return r;
      },
      tips: [],
    });
    terminals[id]!.print(
      `<span class="mut">Este é o PC ${id === 'ana' ? 'da Ana' : 'do Bruno'}. Comece clonando o projeto:</span>\n<span class="good">git clone ${URL}</span>\n<span class="mut">Digite "help" para ver os comandos. Tab completa; ↑↓ navegam no histórico.</span>`,
    );
  }

  const files = new FilesPanel(
    q('[data-files]'),
    () => world,
    (userId) => {
      lastUser = userId;
      renderAll(true, new Map());
      terminals[userId]?.refreshPrompt();
    },
  );

  // ------------------------------------------------------------------ render

  function aheadBehind(repo: Repo): string {
    if (repo.head.kind !== 'branch') return '';
    const b = repo.head.ref.slice(11);
    const up = repo.upstreams.get(b);
    if (!up) return ' · sem upstream';
    const local = repo.refs.get(repo.head.ref);
    const remote = repo.refs.get(`refs/remotes/${up.remote}/${up.merge.slice(11)}`);
    if (!local || !remote) return '';
    const al = ancestors(repo, local);
    const ar = ancestors(repo, remote);
    const ahead = [...al].filter((h) => !ar.has(h)).length;
    const behind = [...ar].filter((h) => !al.has(h)).length;
    if (!ahead && !behind) return ` · em dia com origin/${b}`;
    return ` · ${ahead ? `${ahead} à frente` : ''}${ahead && behind ? ', ' : ''}${behind ? `${behind} atrás` : ''}`;
  }

  function renderRepo(id: string, fresh: Set<Hash>, animate: boolean) {
    const col = cols[id]!;
    const repo = repoOf(id);
    const box = col.querySelector<HTMLElement>('.graphbox')!;
    const sub = col.querySelector<HTMLElement>('.sub')!;
    const pill = col.querySelector<HTMLElement>('.pill')!;
    const inspect = col.querySelector<HTMLElement>('.inspect')!;
    let empty = box.querySelector<HTMLElement>('.empty');
    const svg = box.querySelector('svg');
    if (!repo) {
      if (svg) svg.style.display = 'none';
      if (!empty) {
        empty = document.createElement('div');
        empty.className = 'empty';
        box.appendChild(empty);
      }
      empty.innerHTML = `<span>Ainda sem o projeto neste PC.</span><span>Rode <code>git clone ${URL}</code> no terminal abaixo.</span>`;
      sub.textContent = '~ (sem repositório)';
      pill.hidden = true;
      inspect.hidden = true;
      return;
    }
    empty?.remove();
    if (svg) svg.style.display = '';
    graphs[id]!.render(repo, fresh, animate);

    if (id === 'gitlab') {
      sub.textContent = `gitlab.com/time/site · ${[...repo.refs.keys()].filter((r) => r.startsWith('refs/heads/')).length} branch(es)`;
      pill.hidden = true;
    } else {
      const op = repo.op;
      const conflicts = repo.conflicts.size;
      sub.textContent =
        repo.head.kind === 'branch'
          ? `~/site · na branch ${repo.head.ref.slice(11)}${aheadBehind(repo)}`
          : `~/site · HEAD solto em ${short(repo.head.hash)}`;
      const label = op
        ? `${op.kind === 'rebase' ? 'rebase' : op.kind === 'merge' ? 'merge' : 'cherry-pick'} em andamento${conflicts ? ' · conflito' : ''}`
        : '';
      pill.hidden = !label;
      pill.textContent = label;
    }

    const sel = graphs[id]!.selected;
    if (sel && repo.objects.has(sel)) {
      const c = getCommit(repo, sel);
      const refs = [...repo.refs]
        .filter(([, h]) => h === sel)
        .map(([r]) => r.replace(/^refs\/(heads|remotes)\//, ''));
      const copy = copies.get(sel);
      const node = graphs[id]!.layout?.byHash.get(sel);
      inspect.hidden = false;
      inspect.innerHTML = [
        ['commit', `${sel}${node?.orphan ? ' (órfão)' : ''}`],
        ['parent', c.parents.length ? c.parents.map(short).join(', ') : '— (commit inicial)'],
        ['tree', `${short(c.treeHash)} · ${Object.keys(c.tree).join(', ')}`],
        ['autoria', `${c.author.name} · ${new Date(c.author.time * 1000).toLocaleString('pt-BR')}`],
        ['commit em', new Date(c.committer.time * 1000).toLocaleString('pt-BR')],
        ...(copy ? [['cópia de', `${short(copy)} (mesma mudança, outro pai)`]] : []),
        ...(refs.length ? [['refs', refs.join(', ')]] : []),
        ['mensagem', c.message],
      ]
        .map(([k, v]) => `<span class="k">${k}</span><span class="v">${esc(v!)}</span>`)
        .join('');
    } else {
      inspect.hidden = true;
    }
  }

  function renderGitLabPanel() {
    const panel = q('.gl');
    const repo = world.remote('gitlab');
    const branches = [...repo.refs.keys()]
      .filter((r) => r.startsWith('refs/heads/') && r !== 'refs/heads/main')
      .map((r) => r.slice(11));
    const prev = panel.querySelector<HTMLSelectElement>('select')?.value;
    const msg = panel.querySelector('.mr')?.outerHTML ?? '';
    panel.innerHTML = `
      <h3>Merge requests</h3>
      ${
        branches.length
          ? `<div class="row"><select aria-label="Branch de origem">${branches.map((b) => `<option ${b === prev ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select><span>→ main</span><button type="button" class="primary" data-mr>Merge</button></div>`
          : '<span class="xempty" style="padding:0">Envie uma branch (<code>git push -u origin minha-branch</code>) para abrir um merge request.</span>'
      }
      ${msg}
      <label><input type="checkbox" data-protect ${repo.protectedBranches.has('main') ? 'checked' : ''}/> main protegida contra force push</label>`;
    panel.querySelector('[data-mr]')?.addEventListener('click', () => {
      const source = panel.querySelector<HTMLSelectElement>('select')!.value;
      const iid = mrCounter++;
      const r = world.mergeRequest('gitlab', {
        source,
        iid,
        title: `Merge de ${source}`,
        by: { name: 'GitLab', email: 'gitlab@time.dev' },
        deleteSource: true,
      });
      const items: ExplainItem[] =
        r.status === 'merged'
          ? [
              {
                tone: 'good',
                text: `O GitLab criou o commit de merge \`${short(r.hash!)}\` no servidor e apagou a branch \`${source}\`. Os PCs só vão ver isso depois de \`git fetch\` ou \`git pull\`.`,
              },
            ]
          : r.status === 'conflict'
            ? [
                {
                  tone: 'bad',
                  text: `Merge bloqueado: conflito em ${r.conflicts.map((c) => `\`${c}\``).join(', ')}. No PC de quem fez a branch: \`git fetch\`, \`git merge origin/main\`, resolver, commitar e dar push. O MR destrava sozinho.`,
                },
              ]
            : [{ tone: 'info', text: `\`${source}\` não tem nada que a main ainda não tenha.` }];
      const status =
        r.status === 'merged'
          ? `<div class="mr good">!${iid} merged · ${esc(r.summary ?? '')}</div>`
          : r.status === 'conflict'
            ? `<div class="mr bad">!${iid} · Merge blocked: merge conflicts must be resolved (${esc(r.conflicts.join(', '))})</div>`
            : `<div class="mr">!${iid} · nada a fazer</div>`;
      addExplanation(
        'gitlab',
        `Merge request !${iid}: ${source} → main`,
        items,
        r.status === 'conflict' ? 1 : 0,
      );
      renderAll(true, freshFrom(r.events));
      panelMsg(status);
    });
    panel.querySelector<HTMLInputElement>('[data-protect]')?.addEventListener('change', (e) => {
      world.setProtected('gitlab', 'main', (e.target as HTMLInputElement).checked);
      renderAll(true, new Map());
    });
  }

  function panelMsg(html: string) {
    const panel = q('.gl');
    panel.querySelector('.mr')?.remove();
    const row = panel.querySelector('.row') ?? panel.querySelector('h3');
    row!.insertAdjacentHTML('afterend', html);
  }

  function tipsFor(id: string): string[] {
    const repo = world.user(id).repo;
    if (!repo) return [`git clone ${URL}`];
    if (repo.op?.kind === 'merge') return ['git status', 'git add .', 'git commit', 'git merge --abort'];
    if (repo.op?.kind === 'rebase')
      return ['git status', 'git add .', 'git rebase --continue', 'git rebase --abort'];
    if (repo.op?.kind === 'cherry-pick')
      return ['git status', 'git add .', 'git cherry-pick --continue', 'git cherry-pick --abort'];
    const s = workStatus(repo);
    if (s.staged.length) return ['git status', 'git commit -m "..."', 'git diff --staged'];
    if (s.unstaged.length || s.untracked.length)
      return ['git status', 'git add .', 'git commit -am "..."', 'git diff'];
    return [
      'git status',
      'git log --oneline --graph --all',
      'git pull --rebase',
      'git push',
      "sed -i 's/3000/8080/' config.yml",
    ];
  }

  function renderAll(animate: boolean, fresh: Map<string, Set<Hash>>) {
    for (const id of ['ana', 'gitlab', 'bruno']) renderRepo(id, fresh.get(id) ?? new Set(), animate);
    renderGitLabPanel();
    for (const id of ['ana', 'bruno']) {
      terminals[id]!.setTips(tipsFor(id));
      terminals[id]!.refreshPrompt();
      cols[id]!.classList.toggle('active', lastUser === id);
    }
    files.render();
  }

  function freshFrom(events: GitEvent[]): Map<string, Set<Hash>> {
    const fresh = new Map<string, Set<Hash>>();
    const add = (repo: string, h: Hash) => fresh.set(repo, (fresh.get(repo) ?? new Set()).add(h));
    for (const e of events) {
      if (e.type === 'commit-created') {
        add(e.repo, e.hash);
        if (e.copyOf) copies.set(e.hash, e.copyOf);
      }
      if (e.type === 'objects-transferred') for (const h of e.hashes) add(e.to, h);
    }
    return fresh;
  }

  function addExplanation(user: string, cmd: string, items: ExplainItem[], exitCode: number) {
    if (!items.length && exitCode === 0) return;
    if (!items.length)
      items = [{ tone: 'warn', text: 'O comando falhou. A mensagem do Git, no terminal, diz o motivo.' }];
    explainEl.querySelector('.xempty')?.remove();
    const card = document.createElement('div');
    card.className = 'xcard';
    card.innerHTML =
      `<div class="xhead"><span class="badge ${user}">${esc(NAMES[user] ?? user)}</span><code>${esc(cmd)}</code></div>` +
      items.map((i) => `<div class="xi ${i.tone}">${md(i.text)}</div>`).join('');
    explainEl.prepend(card);
    while (explainEl.childElementCount > 40) explainEl.lastElementChild?.remove();
  }

  function afterRun(id: string, r: RunResult) {
    lastUser = id;
    const fresh = freshFrom(r.events);
    renderAll(true, fresh);
    const conflict = r.events.find((e) => e.type === 'conflict');
    if (r.ui.edit) files.show(id, r.ui.edit, true);
    // num conflito, abre direto o primeiro arquivo em conflito
    else if (conflict) files.show(id, conflict.files[0]?.path);
    else if (files.currentUser !== id && /^(echo|sed|touch|rm|mv)\b/.test(r.line.trim())) files.show(id);
    else files.render();
    flowsFrom(r.events, r.line).forEach((f, i) => {
      const from = cols[f.from]?.querySelector<HTMLElement>('.colhead');
      const to = cols[f.to]?.querySelector<HTMLElement>('.colhead');
      if (from && to) sendPacket(reposEl, from, to, f, i * 700);
    });
    addExplanation(id, r.line, explain(r, NAMES), r.exitCode);
  }

  // ------------------------------------------------------------------ ações

  root.querySelector('[data-act=clone]')!.addEventListener('click', () => {
    for (const id of ['ana', 'bruno']) if (!world.user(id).repo) terminals[id]!.submit(`git clone ${URL}`);
  });
  root.querySelector('[data-act=undo]')!.addEventListener('click', () => {
    if (!world.undo()) return;
    if (lastUser && terminals[lastUser])
      terminals[lastUser]!.print('<span class="mut">↶ último comando desfeito</span>');
    renderAll(true, new Map());
  });
  root.querySelector('[data-act=reset]')!.addEventListener('click', () => {
    world = createWorld();
    mrCounter = 1;
    copies.clear();
    lastUser = null;
    for (const id of ['ana', 'bruno']) {
      terminals[id]!.clear();
      terminals[id]!.print(
        `<span class="mut">Mundo recomeçado. Clone o projeto:</span> <span class="good">git clone ${URL}</span>`,
      );
    }
    explainEl.innerHTML = '<p class="xempty">As explicações de cada comando aparecem aqui.</p>';
    for (const g of Object.values(graphs)) g.selected = null;
    renderAll(false, new Map());
  });
  root.querySelector('[data-act=clear-x]')!.addEventListener('click', () => {
    explainEl.innerHTML = '<p class="xempty">As explicações de cada comando aparecem aqui.</p>';
  });

  files.show('ana');
  renderAll(false, new Map());
  terminals.ana!.focus();
}
