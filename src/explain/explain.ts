// Traduz os eventos do motor em explicações curtas em PT-BR.
// Texto entre crases (`assim`) vira código na interface.

import type { GitEvent, RunResult } from '../engine';
import { short } from '../engine';

export type Tone = 'info' | 'good' | 'warn' | 'bad';

export interface ExplainItem {
  tone: Tone;
  text: string;
}

const refName = (ref: string) => ref.replace(/^refs\/(heads|remotes)\//, '');
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function explain(result: RunResult, names: Record<string, string>): ExplainItem[] {
  const items: ExplainItem[] = [];
  const who = (id: string) => names[id] ?? id;
  const where = (id: string) =>
    id === 'gitlab' ? 'no GitLab' : `no PC ${id === 'ana' ? 'da' : 'do'} ${who(id)}`;
  const ev = result.events;
  const has = (t: GitEvent['type']) => ev.some((e) => e.type === t);

  for (const e of ev) {
    switch (e.type) {
      case 'push':
        for (const r of e.refs) {
          const b = refName(r.ref);
          if (r.result === 'ok')
            items.push({
              tone: 'good',
              text: `O GitLab aceitou o push de \`${b}\`: foi um fast-forward (o commit novo descende da ponta que estava lá), então bastou avançar o ponteiro.`,
            });
          else if (r.result === 'new')
            items.push({
              tone: 'good',
              text: `A branch \`${b}\` foi criada no GitLab. Agora outras pessoas podem buscá-la.`,
            });
          else if (r.result === 'forced')
            items.push({
              tone: 'bad',
              text: `Force push: o ponteiro \`${b}\` do GitLab foi sobrescrito. Commits que só existiam lá deixam de fazer parte da branch.`,
            });
          else if (r.result === 'rejected-fetch-first')
            items.push({
              tone: 'warn',
              text: `Push recusado: o GitLab tem commits em \`${b}\` que você ainda não tem (alguém enviou antes). Traga e integre primeiro: \`git pull --rebase\` ou \`git fetch\` + \`git merge\`.`,
            });
          else if (r.result === 'rejected-non-fast-forward')
            items.push({
              tone: 'warn',
              text: `Push recusado: seu \`${b}\` não descende do que está no GitLab. Isso acontece quando um commit já enviado foi reescrito (amend, rebase, reset).`,
            });
          else if (r.result === 'rejected-stale')
            items.push({
              tone: 'good',
              text: `O \`--force-with-lease\` protegeu o trabalho dos outros: o \`${b}\` do GitLab mudou desde o seu último fetch, então o force foi cancelado.`,
            });
          else if (r.result === 'rejected-protected')
            items.push({
              tone: 'warn',
              text: `\`${b}\` é uma branch protegida no GitLab: force push não é permitido.`,
            });
          else if (r.result === 'deleted')
            items.push({ tone: 'info', text: `A branch \`${b}\` foi apagada do GitLab.` });
        }
        break;
      case 'fetch': {
        const moved = e.refs.filter((r) => r.new);
        if (moved.length && result.line.includes('fetch'))
          items.push({
            tone: 'info',
            text: `O fetch baixou o que havia de novo e moveu ${moved.map((r) => `\`${refName(r.ref)}\``).join(', ')}. Suas branches locais e seus arquivos não mudaram.`,
          });
        break;
      }
      case 'fast-forward':
        items.push({
          tone: 'good',
          text: `Fast-forward: \`${refName(e.ref)}\` só andou para a frente, de \`${short(e.from)}\` para \`${short(e.to)}\`, sem criar commit de merge.`,
        });
        break;
      case 'commit-created':
        if (e.via === 'merge' && e.parents.length > 1)
          items.push({
            tone: 'info',
            text: `Commit de merge \`${short(e.hash)}\` criado com dois pais: ele junta as duas linhas de trabalho.`,
          });
        else if (e.via === 'rebase' && e.copyOf)
          items.push({
            tone: 'info',
            text: `\`${short(e.copyOf)}\` foi copiado para \`${short(e.hash)}\`: mesma mudança e mensagem, mas outro pai, por isso outro hash.`,
          });
        else if (e.via === 'cherry-pick' && e.copyOf)
          items.push({
            tone: 'info',
            text: `As mudanças de \`${short(e.copyOf)}\` foram reaplicadas num commit novo, \`${short(e.hash)}\`.`,
          });
        else if (e.via === 'amend' && e.copyOf)
          items.push({
            tone: 'info',
            text: `O \`--amend\` não edita commits: criou \`${short(e.hash)}\` no lugar de \`${short(e.copyOf)}\`. Se o antigo já tinha sido enviado, o próximo push será recusado.`,
          });
        break;
      case 'conflict': {
        const files = e.files.map((f) => `\`${f.path}\``).join(', ');
        const next =
          e.op === 'merge'
            ? '`git commit`'
            : e.op === 'rebase'
              ? '`git rebase --continue`'
              : '`git cherry-pick --continue`';
        const abort = `\`git ${e.op === 'merge' ? 'merge' : e.op} --abort\``;
        items.push({
          tone: 'bad',
          text: `Conflito em ${files}: os dois lados mudaram as mesmas linhas e o Git não sabe qual escolher. Edite o arquivo até ficar certo, rode \`git add\` e depois ${next}. Para desistir: ${abort}.`,
        });
        if (e.op === 'rebase' || e.op === 'cherry-pick')
          items.push({
            tone: 'warn',
            text: `Atenção à inversão: no ${e.op}, o \`HEAD\` (em cima dos marcadores) é a base nova, e o commit sendo reaplicado (\`${e.theirs.label}\`) vem embaixo.`,
          });
        else
          items.push({
            tone: 'info',
            text: `Em cima dos marcadores (\`HEAD\`) está a sua versão; embaixo, a que está chegando (\`${e.theirs.label.slice(0, 12)}\`).`,
          });
        break;
      }
      case 'orphaned':
        items.push({
          tone: e.repo === 'gitlab' ? 'bad' : 'warn',
          text: `${plural(e.hashes.length, 'commit ficou órfão', 'commits ficaram órfãos')} ${where(e.repo)}: nenhuma branch aponta mais para ${e.hashes.length === 1 ? 'ele' : 'eles'}. ${
            e.repo === 'gitlab'
              ? 'Quem não tiver uma cópia local perdeu esse trabalho.'
              : 'Ainda dá para recuperar pelo `git reflog` (até o `git gc` limpar).'
          }`,
        });
        break;
      case 'recovered':
        items.push({
          tone: 'good',
          text: `${plural(e.hashes.length, 'commit órfão voltou', 'commits órfãos voltaram')} a ser alcançáveis ${where(e.repo)}.`,
        });
        break;
      case 'op-finished':
        if (e.op === 'rebase')
          items.push({
            tone: 'good',
            text: 'Rebase concluído: a branch agora aponta para as cópias, numa linha reta em cima da base nova.',
          });
        if (e.op === 'merge') items.push({ tone: 'good', text: 'Merge concluído.' });
        break;
      case 'op-aborted':
        items.push({ tone: 'info', text: `O ${e.op} foi cancelado e tudo voltou ao estado de antes.` });
        break;
      case 'refused':
        items.push(refusal(e.code));
        break;
      case 'head-moved':
        if (e.to.kind === 'detached' && !has('op-started') && !result.line.includes('rebase'))
          items.push({
            tone: 'warn',
            text: 'HEAD solto (detached): você não está em nenhuma branch. Commits feitos aqui ficam órfãos se você trocar de branch sem criar uma.',
          });
        break;
      default:
        break;
    }
  }
  return items;
}

function refusal(code: Extract<GitEvent, { type: 'refused' }>['code']): ExplainItem {
  switch (code) {
    case 'divergent-pull':
      return {
        tone: 'warn',
        text: 'Seu histórico e o do remoto divergiram, e o Git atual pede que você escolha como juntar: `git pull --no-rebase` (merge) ou `git pull --rebase`.',
      };
    case 'dirty-worktree':
      return {
        tone: 'warn',
        text: 'Você tem mudanças não commitadas que seriam sobrescritas. Faça commit (ou descarte) antes.',
      };
    case 'untracked-overwritten':
      return {
        tone: 'warn',
        text: 'Um arquivo não rastreado seria sobrescrito. Mova ou apague o arquivo antes.',
      };
    case 'no-upstream':
      return {
        tone: 'info',
        text: 'A branch ainda não tem um par no remoto. Use `git push -u origin <branch>` na primeira vez.',
      };
    case 'nothing-to-commit':
      return {
        tone: 'info',
        text: 'Nada para commitar: o staging está igual ao último commit. Use `git add` antes.',
      };
    case 'unmerged-files':
    case 'op-in-progress':
      return {
        tone: 'warn',
        text: 'Há uma operação em andamento. Termine (resolva os conflitos) ou cancele com `--abort` antes.',
      };
    case 'branch-not-merged':
      return {
        tone: 'warn',
        text: 'Essa branch tem commits que não estão em nenhuma outra. Apagar com `-d` é bloqueado; `-D` força e deixa esses commits órfãos.',
      };
  }
}
