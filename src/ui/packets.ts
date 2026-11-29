// "Pacotes" animados entre as colunas: mostram push, fetch e clone acontecendo.

import type { GitEvent } from '../engine';

export interface Flow {
  from: string;
  to: string;
  label: string;
  kind: 'ok' | 'bad' | 'force';
}

/** Deduz das eventos do motor o que trafegou pela rede. */
export function flowsFrom(events: GitEvent[], line: string): Flow[] {
  const flows: Flow[] = [];
  for (const e of events) {
    if (e.type === 'push') {
      const results = e.refs.map((r) => r.result).filter((r) => r !== 'up-to-date');
      if (!results.length) continue;
      const bad = results.some((r) => r.startsWith('rejected'));
      const forced = results.includes('forced');
      flows.push({
        from: e.from,
        to: e.to,
        label: forced ? 'push --force' : 'push',
        kind: bad ? 'bad' : forced ? 'force' : 'ok',
      });
    } else if (e.type === 'objects-transferred' && e.via !== 'push' && e.hashes.length) {
      const label = e.via === 'clone' ? 'clone' : /\bpull\b/.test(line) ? 'pull' : 'fetch';
      flows.push({
        from: e.from,
        to: e.to,
        label: `${label} · ${e.hashes.length} commit${e.hashes.length === 1 ? '' : 's'}`,
        kind: 'ok',
      });
    }
  }
  return flows;
}

export function sendPacket(
  container: HTMLElement,
  fromEl: HTMLElement,
  toEl: HTMLElement,
  flow: Flow,
  delay = 0,
) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  window.setTimeout(() => {
    const box = container.getBoundingClientRect();
    const a = fromEl.getBoundingClientRect();
    const b = toEl.getBoundingClientRect();
    const p = document.createElement('div');
    p.className = `packet ${flow.kind}`;
    p.textContent = flow.label;
    container.appendChild(p);
    const pw = p.offsetWidth;
    const ax = a.left - box.left + a.width / 2 - pw / 2;
    const ay = a.top - box.top + a.height + 6;
    const bx = b.left - box.left + b.width / 2 - pw / 2;
    const by = b.top - box.top + b.height + 6;
    p.style.transition = 'none';
    p.style.transform = `translate(${ax}px, ${ay}px)`;
    void p.offsetWidth;
    p.style.transition = '';
    requestAnimationFrame(() => {
      p.style.transform = `translate(${bx}px, ${by}px)`;
    });
    window.setTimeout(
      () => {
        p.classList.add('hit');
        if (flow.kind === 'bad') {
          p.textContent = '✕ recusado';
          const col = toEl.closest('.col');
          col?.classList.add('flash-bad');
          window.setTimeout(() => col?.classList.remove('flash-bad'), 900);
        } else if (flow.kind === 'ok') p.textContent = `✓ ${flow.label}`;
      },
      reduce ? 0 : 950,
    );
    window.setTimeout(() => (p.style.opacity = '0'), reduce ? 1200 : 2000);
    window.setTimeout(() => p.remove(), reduce ? 1700 : 2600);
  }, delay);
}
