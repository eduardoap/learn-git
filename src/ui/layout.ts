// Layout do grafo: linhas (mais novo no topo) e colunas ("lanes") calculadas
// a partir do repositório, como o `git log --graph`. Puro, sem DOM.

import { getCommit, reachable } from '../engine';
import type { Hash, Repo } from '../engine';

export interface GraphNode {
  hash: Hash;
  row: number;
  lane: number;
  parents: Hash[];
  orphan: boolean;
  author: string;
  message: string;
}

export interface GraphLayout {
  nodes: GraphNode[];
  byHash: Map<Hash, GraphNode>;
  lanes: number;
  rows: number;
}

export function layoutRepo(repo: Repo): GraphLayout {
  const live = reachable(repo);
  const all = [...repo.objects.values()];
  const depth = new Map<Hash, number>();
  const depthOf = (h: Hash): number => {
    const known = depth.get(h);
    if (known !== undefined) return known;
    const c = repo.objects.get(h);
    const d =
      c && c.parents.length
        ? 1 + Math.max(...c.parents.filter((p) => repo.objects.has(p)).map(depthOf), -1)
        : 0;
    depth.set(h, d);
    return d;
  };
  // mais novo primeiro; empate resolvido pela profundidade (filho antes do pai)
  all.sort(
    (a, b) =>
      b.committer.time - a.committer.time ||
      depthOf(b.hash) - depthOf(a.hash) ||
      a.hash.localeCompare(b.hash),
  );

  // commits alcançáveis primeiro nas colunas da esquerda: começa pelas pontas das branches
  const lanes: (Hash | null)[] = [];
  const nodes: GraphNode[] = [];
  const byHash = new Map<Hash, GraphNode>();
  let maxLanes = 1;

  all.forEach((c, row) => {
    let lane = lanes.indexOf(c.hash);
    if (lane < 0) {
      lane = lanes.indexOf(null);
      if (lane < 0) lane = lanes.length;
    }
    // outras colunas que esperavam este commit se encerram aqui
    for (let i = 0; i < lanes.length; i++) if (i !== lane && lanes[i] === c.hash) lanes[i] = null;
    const parents = c.parents.filter((p) => repo.objects.has(p));
    lanes[lane] = parents[0] ?? null;
    for (const p of parents.slice(1)) {
      if (lanes.includes(p)) continue;
      let free = lanes.indexOf(null);
      if (free < 0) free = lanes.length;
      lanes[free] = p;
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    maxLanes = Math.max(maxLanes, lane + 1, lanes.length);
    const node: GraphNode = {
      hash: c.hash,
      row,
      lane,
      parents,
      orphan: !live.has(c.hash),
      author: getCommit(repo, c.hash).author.name,
      message: c.message.split('\n')[0] ?? '',
    };
    nodes.push(node);
    byHash.set(c.hash, node);
  });

  return { nodes, byHash, lanes: maxLanes, rows: nodes.length };
}
