import { makeCommit } from '../graph';
import type { GitEvent } from '../events';
import type { Ctx } from '../repo';
import { GitError } from '../repo';
import type { Commit, Hash, Repo, Signature, Tree, User } from '../types';

/** O que cada comando git recebe. */
export interface GitCtx extends Ctx {
  user: User;
  /** acesso aos remotos do mundo (clone/fetch/push) */
  lookupRemote(url: string): Repo | null;
}

export type GitCommand = (ctx: GitCtx, args: string[]) => void;

export const sign = (ctx: GitCtx): Signature => ({
  name: ctx.user.name,
  email: ctx.user.email,
  time: ctx.now,
});

export function createCommit(
  ctx: GitCtx,
  fields: { tree: Tree; parents: Hash[]; message: string; author?: Signature },
  via: Extract<GitEvent, { type: 'commit-created' }>['via'],
  copyOf?: Hash,
): Commit {
  const commit = makeCommit({
    tree: { ...fields.tree },
    parents: fields.parents,
    message: fields.message,
    author: fields.author ?? sign(ctx),
    committer: sign(ctx),
  });
  ctx.repo.objects.set(commit.hash, commit);
  ctx.events.push({
    type: 'commit-created',
    repo: ctx.repo.id,
    hash: commit.hash,
    parents: commit.parents,
    via,
    ...(copyOf ? { copyOf } : {}),
  });
  return commit;
}

// ---------------------------------------------------------------- argumentos

export interface ArgSpec {
  /** flags booleanas: nome longo -> letra curta opcional. ex.: { all: 'a', amend: '' } */
  flags?: Record<string, string>;
  /** opções com valor: nome longo -> letra curta opcional. ex.: { message: 'm' } */
  options?: Record<string, string>;
}

export interface Parsed {
  flags: Set<string>;
  options: Map<string, string[]>;
  positional: string[];
  /** caminhos depois de `--` */
  paths: string[];
  opt(name: string): string | undefined;
}

export function parseArgs(command: string, args: string[], spec: ArgSpec): Parsed {
  const flags = new Set<string>();
  const options = new Map<string, string[]>();
  const positional: string[] = [];
  const paths: string[] = [];
  const longFlags = spec.flags ?? {};
  const longOpts = spec.options ?? {};
  const shortFlag = new Map(
    Object.entries(longFlags)
      .filter(([, s]) => s)
      .map(([l, s]) => [s, l]),
  );
  const shortOpt = new Map(
    Object.entries(longOpts)
      .filter(([, s]) => s)
      .map(([l, s]) => [s, l]),
  );
  const addOpt = (name: string, value: string) => options.set(name, [...(options.get(name) ?? []), value]);
  const unknown = (a: string) =>
    new GitError(
      `error: unknown ${a.startsWith('--') ? 'option' : 'switch'} \`${a.replace(/^-+/, '')}'\nusage: git ${command} ...`,
      129,
    );

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--') {
      paths.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const [name, inline] = a.slice(2).split(/=(.*)/s) as [string, string | undefined];
      if (name in longFlags) flags.add(name);
      else if (name.startsWith('no-') && name.slice(3) in longFlags) flags.delete(name.slice(3));
      else if (name in longOpts) {
        const value = inline ?? args[++i];
        if (value === undefined) throw new GitError(`error: option \`${name}' requires a value`, 129);
        addOpt(name, value);
      } else throw unknown(a);
    } else if (a.startsWith('-') && a.length > 1 && !/^-\d+$/.test(a)) {
      // flags curtas combinadas: -am "msg"
      const chars = a.slice(1);
      for (let j = 0; j < chars.length; j++) {
        const ch = chars[j]!;
        if (shortFlag.has(ch)) flags.add(shortFlag.get(ch)!);
        else if (shortOpt.has(ch)) {
          const rest = chars.slice(j + 1);
          const value = rest || args[++i];
          if (value === undefined) throw new GitError(`error: switch \`${ch}' requires a value`, 129);
          addOpt(shortOpt.get(ch)!, value);
          break;
        } else throw unknown(`-${ch}`);
      }
    } else positional.push(a);
  }
  return { flags, options, positional, paths, opt: (n) => options.get(n)?.at(-1) };
}
