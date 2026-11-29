// Grafo SVG de um repositório. Cada commit, aresta e ref vira um elemento identificado
// pelo hash/nome: entre um comando e outro só os atributos mudam, e o CSS anima.

import { short } from '../engine';
import type { Hash, Repo } from '../engine';
import type { GraphLayout } from './layout';
import { layoutRepo } from './layout';

const NS = 'http://www.w3.org/2000/svg';
const W = 470;
const ROWH = 34;
const PADY = 12;
const LANE = 18;
const LANE0 = 16;

type Who = 'ana' | 'bruno' | 'gitlab';

const svgEl = <K extends keyof SVGElementTagNameMap>(
  name: K,
  attrs: Record<string, string | number> = {},
  parent?: Element,
) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (parent) parent.appendChild(e);
  return e;
};

/** curvas sempre com a mesma estrutura M-L-C-L, para o CSS conseguir animar o `d` */
function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) return `M${x1} ${y1} L${x1} ${y1} C${x1} ${y1} ${x2} ${y1} ${x2} ${y1} L${x2} ${y2}`;
  if (x2 < x1)
    return `M${x1} ${y1} L${x1} ${y2 - ROWH} C${x1} ${y2 - ROWH * 0.4} ${x2} ${y2 - ROWH * 0.6} ${x2} ${y2} L${x2} ${y2}`;
  return `M${x1} ${y1} L${x1} ${y1} C${x1} ${y1 + ROWH * 0.6} ${x2} ${y1 + ROWH * 0.4} ${x2} ${y1 + ROWH} L${x2} ${y2}`;
}

const refCat = (n: string) =>
  n === 'HEAD'
    ? 0
    : n.startsWith('origin/')
      ? 2
      : n === 'MERGE_HEAD' || n === 'ORIG_HEAD' || n === 'CHERRY_PICK_HEAD'
        ? 3
        : 1;

interface NodeEls {
  g: SVGGElement;
  dot: SVGCircleElement;
  lbl: SVGTextElement;
  msg: SVGTextElement;
  msgText: SVGTSpanElement;
  msgTag: SVGTSpanElement;
  title: SVGTitleElement;
}

export class RepoGraph {
  private svg: SVGSVGElement;
  private gEdges: SVGGElement;
  private gNodes: SVGGElement;
  private gText: SVGGElement;
  private gChips: SVGGElement;
  private nodes = new Map<Hash, NodeEls>();
  private edges = new Map<string, SVGPathElement>();
  private chips = new Map<string, { g: SVGGElement; rect: SVGRectElement; t: SVGTextElement }>();
  private colorOf: (author: string) => string;
  selected: Hash | null = null;
  layout: GraphLayout | null = null;

  constructor(
    private box: HTMLElement,
    private who: Who,
    opts: { colorOf: (author: string) => string; onSelect: (hash: Hash) => void },
  ) {
    this.colorOf = opts.colorOf;
    this.svg = svgEl('svg', { role: 'img', 'aria-label': `Grafo de commits: ${who}` });
    this.gEdges = svgEl('g', {}, this.svg);
    this.gNodes = svgEl('g', {}, this.svg);
    this.gText = svgEl('g', {}, this.svg);
    this.gChips = svgEl('g', {}, this.svg);
    this.svg.addEventListener('click', (e) => {
      const g = (e.target as Element).closest('[data-hash]');
      if (g) opts.onSelect(g.getAttribute('data-hash')!);
    });
    box.appendChild(this.svg);
  }

  render(repo: Repo, fresh: Set<Hash>, animate: boolean) {
    this.svg.classList.toggle('no-anim', !animate);
    const layout = layoutRepo(repo);
    this.layout = layout;
    const H = PADY * 2 + Math.max(layout.rows, 1) * ROWH;
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const textX = LANE0 + (layout.lanes - 1) * LANE + 18;
    const pos = (row: number, lane: number) => ({ x: LANE0 + lane * LANE, y: PADY + row * ROWH + ROWH / 2 });

    // commits
    const seen = new Set<Hash>();
    for (const n of layout.nodes) {
      seen.add(n.hash);
      let els = this.nodes.get(n.hash);
      const { x, y } = pos(n.row, n.lane);
      if (!els) {
        const g = svgEl('g', { class: 'node', 'data-hash': n.hash }, this.gNodes);
        svgEl('circle', { class: 'ring', r: 7, cx: 0, cy: 0 }, g);
        const dot = svgEl('circle', { class: 'dotc', r: 6.5, cx: 0, cy: 0 }, g);
        const title = svgEl('title', {}, g);
        const lbl = svgEl('text', { class: 'lbl', x: 0, y: 4, 'data-hash': n.hash }, this.gText);
        const msg = svgEl('text', { class: 'msg', x: 0, y: 4, 'data-hash': n.hash }, this.gText);
        const msgText = svgEl('tspan', {}, msg);
        const msgTag = svgEl('tspan', { class: 'orph' }, msg);
        // nasce já na posição final, invisível, e aparece
        for (const e of [g, lbl]) {
          e.style.transform = `translate(${e === g ? x : textX}px, ${y}px)`;
          e.style.opacity = '0';
        }
        els = { g, dot, lbl, msg, msgText, msgTag, title };
        this.nodes.set(n.hash, els);
        void g.getBoundingClientRect();
      }
      els.dot.setAttribute('fill', this.colorOf(n.author));
      els.g.style.transform = `translate(${x}px, ${y}px)`;
      els.g.style.opacity = '1';
      els.g.classList.toggle('orphan', n.orphan);
      els.g.classList.toggle('fresh', fresh.has(n.hash));
      els.g.classList.toggle('sel', this.selected === n.hash);
      els.lbl.textContent = short(n.hash);
      els.lbl.classList.toggle('orphan', n.orphan);
      els.lbl.style.transform = `translate(${textX}px, ${y}px)`;
      els.lbl.style.opacity = '1';
      els.title.textContent = `${short(n.hash)} · ${n.author} · ${n.message}`;
      if (fresh.has(n.hash)) {
        // reinicia a animação de pulso
        els.g.classList.remove('fresh');
        void els.g.getBoundingClientRect();
        els.g.classList.add('fresh');
      }
    }
    for (const [h, els] of this.nodes) {
      if (seen.has(h)) continue;
      for (const e of [els.g, els.lbl, els.msg]) e.remove();
      this.nodes.delete(h);
    }

    // arestas
    const liveEdges = new Set<string>();
    for (const n of layout.nodes) {
      n.parents.forEach((p, i) => {
        const parent = layout.byHash.get(p);
        if (!parent) return;
        const key = `${n.hash}>${p}`;
        liveEdges.add(key);
        let path = this.edges.get(key);
        const a = pos(n.row, n.lane);
        const b = pos(parent.row, parent.lane);
        const d = edgePath(a.x, a.y, b.x, b.y);
        if (!path) {
          path = svgEl('path', { class: 'edge', d }, this.gEdges);
          path.style.opacity = '0';
          this.edges.set(key, path);
          void path.getBoundingClientRect();
        }
        path.setAttribute('stroke', this.colorOf(i === 0 ? n.author : parent.author));
        path.setAttribute('d', d);
        path.style.setProperty('d', `path("${d}")`);
        path.style.opacity = '1';
        path.classList.toggle('orphan', n.orphan);
      });
    }
    for (const [k, p] of this.edges) {
      if (liveEdges.has(k)) continue;
      p.remove();
      this.edges.delete(k);
    }

    // refs (chips) e mensagens
    const refs = new Map<string, Hash>();
    for (const [ref, h] of repo.refs) {
      if (ref.startsWith('refs/heads/')) refs.set(ref.slice(11), h);
      else if (ref.startsWith('refs/remotes/')) refs.set(ref.slice(13), h);
      else if (ref.startsWith('refs/tags/')) refs.set(`tag: ${ref.slice(10)}`, h);
    }
    if (!repo.bare && repo.head.kind === 'detached') refs.set('HEAD', repo.head.hash);
    for (const sp of ['MERGE_HEAD', 'ORIG_HEAD', 'CHERRY_PICK_HEAD']) {
      const h = repo.special.get(sp);
      if (h && (sp !== 'ORIG_HEAD' || repo.op)) refs.set(sp, h);
    }
    const current = !repo.bare && repo.head.kind === 'branch' ? repo.head.ref.slice(11) : null;
    const at = new Map<Hash, string[]>();
    for (const name of [...refs.keys()].sort((a, b) => refCat(a) - refCat(b) || a.localeCompare(b))) {
      const h = refs.get(name)!;
      at.set(h, [...(at.get(h) ?? []), name]);
    }
    const used = new Set<string>();
    for (const n of layout.nodes) {
      const els = this.nodes.get(n.hash)!;
      const { y } = pos(n.row, n.lane);
      let x = textX + 64;
      for (const name of at.get(n.hash) ?? []) {
        used.add(name);
        let chip = this.chips.get(name);
        if (!chip) {
          const g = svgEl('g', { class: 'chip' }, this.gChips);
          const rect = svgEl('rect', { x: 0, y: 0, height: 19, rx: 4 }, g);
          const t = svgEl('text', { x: 6, y: 13.5 }, g);
          t.textContent = name;
          g.style.transform = `translate(${x}px, ${y - 9.5}px)`;
          g.style.opacity = '0';
          chip = { g, rect, t };
          this.chips.set(name, chip);
          void g.getBoundingClientRect();
        }
        const cat = refCat(name);
        const cls =
          cat === 0
            ? 'det'
            : cat === 2
              ? 'rt'
              : cat === 3
                ? 'sp'
                : `loc-${this.who}${name === current ? ' cur' : ''}`;
        const prot = this.who === 'gitlab' && repo.protectedBranches.has(name) ? ' prot' : '';
        chip.g.setAttribute('class', `chip ${cls}${prot}`);
        chip.t.textContent = prot ? `🔒 ${name}` : name;
        let w: number;
        try {
          w = chip.t.getComputedTextLength() + 12;
        } catch {
          w = 0;
        }
        if (!w || w < 14) w = chip.t.textContent.length * 6.7 + 12;
        chip.rect.setAttribute('width', String(w));
        chip.g.style.transform = `translate(${x}px, ${y - 9.5}px)`;
        chip.g.style.opacity = '1';
        x += w + 5;
      }
      const room = W - x - 4;
      const chars = Math.floor(room / 6);
      if (n.orphan) {
        els.msgText.textContent = '';
        els.msgTag.textContent = this.who === 'gitlab' ? 'órfão no servidor' : 'órfão';
      } else {
        els.msgTag.textContent = '';
        els.msgText.textContent =
          chars < 5 ? '' : n.message.length > chars ? `${n.message.slice(0, chars - 1)}…` : n.message;
      }
      els.msg.style.transform = `translate(${x + 2}px, ${y}px)`;
      els.msg.style.opacity = '1';
    }
    for (const [name, chip] of this.chips) if (!used.has(name)) chip.g.style.opacity = '0';
  }
}
