// Comandos que conversam com o remoto: clone, remote, fetch, pull, push, config.

import { ancestors, getCommit, isAncestor, short } from '../graph';
import type { PushRefResult } from '../events';
import type { Ctx } from '../repo';
import { GitError, currentBranch, headHash, heads, requireHead, shortRef, updateRef } from '../repo';
import type { Hash, Repo } from '../types';
import type { GitCommand, GitCtx } from './context';
import { parseArgs } from './context';
import { doMerge, startRebase } from './integrate';

// ---------------------------------------------------------------- helpers

/** Copia para `to` todos os commits alcançáveis a partir de `tips` que ele ainda não tem. */
export function transfer(from: Repo, to: Repo, tips: Hash[]): Hash[] {
  const copied: Hash[] = [];
  for (const tip of tips) {
    for (const h of ancestors(from, tip)) {
      if (!to.objects.has(h)) {
        to.objects.set(h, from.objects.get(h)!);
        copied.push(h);
      }
    }
  }
  return copied;
}

function remoteOf(ctx: GitCtx, name: string): { name: string; url: string; repo: Repo } {
  const cfg = ctx.repo.remotes.get(name);
  if (!cfg) {
    throw new GitError(
      `fatal: '${name}' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\n` +
        'Please make sure you have the correct access rights\nand the repository exists.',
    );
  }
  const repo = ctx.lookupRemote(cfg.url);
  if (!repo)
    throw new GitError(`ERROR: Repository not found.\nfatal: Could not read from remote repository.`);
  return { name, url: cfg.url, repo };
}

/** git@gitlab.com:time/site.git -> gitlab.com:time/site (como no fmt-merge-msg do Git) */
export const prettyUrl = (url: string) => url.replace(/^[^@/]+@/, '').replace(/\.git$/, '');

/** git@gitlab.com:time/site.git -> https://gitlab.com/time/site */
const webUrl = (url: string) => {
  const m = /^[^@]+@([^:]+):(.+?)(\.git)?$/.exec(url);
  return m ? `https://${m[1]}/${m[2]}` : url.replace(/\.git$/, '');
};

const branchesOf = (repo: Repo) =>
  [...repo.refs.keys()]
    .filter((r) => r.startsWith('refs/heads/'))
    .map((r) => r.slice('refs/heads/'.length))
    .sort();

/**
 * Linhas de atualização como o Git imprime: a coluna do resumo tem 17 caracteres
 * (2 hashes curtos + "..."); no fetch, o nome da ref ocupa ao menos 10.
 */
function refTable(
  rows: { flag: string; summary: string; from: string; to: string; suffix?: string }[],
  kind: 'fetch' | 'push',
): string[] {
  const sw = Math.max(17, ...rows.map((r) => r.summary.length));
  const fw = kind === 'fetch' ? Math.max(10, ...rows.map((r) => r.from.length)) : 0;
  return rows.map((r) => {
    const target = r.to ? ` -> ${r.to}` : '';
    return ` ${r.flag} ${r.summary.padEnd(sw)} ${r.from.padEnd(fw)}${target}${r.suffix ? ` ${r.suffix}` : ''}`.replace(
      /\s+$/,
      '',
    );
  });
}

function subCtx(ctx: GitCtx, repo: Repo): Ctx {
  return { repo, now: ctx.now, out: [], events: ctx.events };
}

// ---------------------------------------------------------------- clone

export const clone: GitCommand = (ctx, args) => {
  const a = parseArgs('clone', args, { flags: { quiet: 'q' } });
  const url = a.positional[0];
  if (!url) throw new GitError('fatal: You must specify a repository to clone.', 129);
  const dir =
    a.positional[1] ??
    url
      .replace(/\.git$/, '')
      .split(/[/:]/)
      .pop() ??
    'repo';
  const remote = ctx.lookupRemote(url);
  ctx.out.push(`Cloning into '${dir}'...`);
  if (!remote) {
    throw new GitError(
      `Cloning into '${dir}'...\nERROR: Repository not found.\nfatal: Could not read from remote repository.\n\n` +
        'Please make sure you have the correct access rights\nand the repository exists.',
    );
  }
  const repo = ctx.repo;
  repo.remotes.set('origin', { name: 'origin', url });
  const tips = [...remote.refs.values()];
  const copied = transfer(remote, repo, tips);
  ctx.events.push({
    type: 'objects-transferred',
    from: remote.id,
    to: repo.id,
    hashes: copied,
    via: 'clone',
  });
  for (const b of branchesOf(remote)) repo.refs.set(`refs/remotes/origin/${b}`, remote.refs.get(heads(b))!);

  const branches = branchesOf(remote);
  if (!branches.length) {
    ctx.out.push('warning: You appear to have cloned an empty repository.');
    return;
  }
  ctx.out.push(
    `remote: Enumerating objects: ${copied.length * 3}, done.`,
    `Receiving objects: 100% (${copied.length * 3}/${copied.length * 3}), done.`,
  );
  const main = branches.includes('main') ? 'main' : branches[0]!;
  const tip = remote.refs.get(heads(main))!;
  repo.head = { kind: 'branch', ref: heads(main) };
  updateRef(ctx, heads(main), tip, `clone: from ${url}`);
  repo.upstreams.set(main, { remote: 'origin', merge: heads(main) });
  const tree = getCommit(repo, tip).tree;
  repo.index = { ...tree };
  repo.worktree = { ...tree };
};

// ---------------------------------------------------------------- remote / config

export const remoteCmd: GitCommand = (ctx, args) => {
  const repo = ctx.repo;
  const [sub, ...rest] = args;
  if (!sub || sub === '-v' || sub === '--verbose') {
    for (const r of repo.remotes.values()) {
      if (sub) ctx.out.push(`${r.name}\t${r.url} (fetch)`, `${r.name}\t${r.url} (push)`);
      else ctx.out.push(r.name);
    }
    return;
  }
  if (sub === 'add') {
    const [name, url] = rest;
    if (!name || !url) throw new GitError('usage: git remote add <name> <url>', 129);
    if (repo.remotes.has(name)) throw new GitError(`error: remote ${name} already exists.`, 3);
    repo.remotes.set(name, { name, url });
    return;
  }
  if (sub === 'remove' || sub === 'rm') {
    const name = rest[0] ?? '';
    if (!repo.remotes.delete(name)) throw new GitError(`error: No such remote: '${name}'`, 2);
    for (const ref of [...repo.refs.keys()])
      if (ref.startsWith(`refs/remotes/${name}/`)) repo.refs.delete(ref);
    return;
  }
  if (sub === 'get-url') {
    const r = repo.remotes.get(rest[0] ?? '');
    if (!r) throw new GitError(`error: No such remote '${rest[0]}'`, 2);
    ctx.out.push(r.url);
    return;
  }
  throw new GitError(`error: unknown subcommand: \`${sub}'`, 129);
};

export const config: GitCommand = (ctx, args) => {
  const pos = args.filter((x) => !x.startsWith('--') || x === '--unset');
  const repo = ctx.repo;
  if (args.includes('--list') || args.includes('-l')) {
    ctx.out.push(`user.name=${ctx.user.name}`, `user.email=${ctx.user.email}`);
    for (const [k, v] of repo.config) ctx.out.push(`${k}=${v}`);
    for (const r of repo.remotes.values()) ctx.out.push(`remote.${r.name}.url=${r.url}`);
    for (const [b, u] of repo.upstreams)
      ctx.out.push(`branch.${b}.remote=${u.remote}`, `branch.${b}.merge=${u.merge}`);
    return;
  }
  if (pos[0] === '--unset') {
    repo.config.delete(pos[1] ?? '');
    return;
  }
  const [key, value] = pos.filter((x) => x !== 'set' && x !== 'get');
  if (!key) throw new GitError('usage: git config [<options>]', 129);
  if (value === undefined) {
    const v =
      key === 'user.name' ? ctx.user.name : key === 'user.email' ? ctx.user.email : repo.config.get(key);
    if (v === undefined) {
      ctx.exitCode = 1;
      return;
    }
    ctx.out.push(v);
    return;
  }
  if (key === 'user.name') ctx.user.name = value;
  else if (key === 'user.email') ctx.user.email = value;
  else repo.config.set(key, value);
};

// ---------------------------------------------------------------- fetch

export function doFetch(ctx: GitCtx, remoteName: string, opts: { prune?: boolean; quiet?: boolean } = {}) {
  const repo = ctx.repo;
  const remote = remoteOf(ctx, remoteName);
  const tips = [...remote.repo.refs.values()];
  const copied = transfer(remote.repo, repo, tips);
  if (copied.length)
    ctx.events.push({
      type: 'objects-transferred',
      from: remote.repo.id,
      to: repo.id,
      hashes: copied,
      via: 'fetch',
    });

  const rows: Parameters<typeof refTable>[0] = [];
  const changes: { ref: string; old: Hash | null; new: Hash | null }[] = [];
  for (const b of branchesOf(remote.repo)) {
    const ref = `refs/remotes/${remoteName}/${b}`;
    const old = repo.refs.get(ref) ?? null;
    const next = remote.repo.refs.get(heads(b))!;
    if (old === next) continue;
    if (!old) rows.push({ flag: '*', summary: '[new branch]', from: b, to: `${remoteName}/${b}` });
    else if (isAncestor(repo, old, next))
      rows.push({ flag: ' ', summary: `${short(old)}..${short(next)}`, from: b, to: `${remoteName}/${b}` });
    else
      rows.push({
        flag: '+',
        summary: `${short(old)}...${short(next)}`,
        from: b,
        to: `${remoteName}/${b}`,
        suffix: ' (forced update)',
      });
    // (o Git imprime dois espaços antes de "(forced update)" no fetch)
    updateRef(ctx, ref, next, old ? `fetch: fast-forward` : 'fetch: storing head');
    changes.push({ ref, old, new: next });
  }
  if (opts.prune) {
    for (const ref of [...repo.refs.keys()]) {
      if (!ref.startsWith(`refs/remotes/${remoteName}/`)) continue;
      const b = ref.slice(`refs/remotes/${remoteName}/`.length);
      if (remote.repo.refs.has(heads(b))) continue;
      rows.push({ flag: '-', summary: '[deleted]', from: '(none)', to: `${remoteName}/${b}` });
      changes.push({ ref, old: repo.refs.get(ref)!, new: null });
      updateRef(ctx, ref, null, 'fetch: prune');
    }
  }
  const main = remote.repo.refs.get(heads('main'));
  if (main) repo.special.set('FETCH_HEAD', main);
  ctx.events.push({ type: 'fetch', from: remote.repo.id, to: repo.id, refs: changes });
  if (rows.length && !opts.quiet) ctx.out.push(`From ${prettyUrl(remote.url)}`, ...refTable(rows, 'fetch'));
}

export const fetch: GitCommand = (ctx, args) => {
  const a = parseArgs('fetch', args, { flags: { prune: 'p', all: '', quiet: 'q' } });
  const names = a.flags.has('all') ? [...ctx.repo.remotes.keys()] : [a.positional[0] ?? 'origin'];
  for (const name of names) doFetch(ctx, name, { prune: a.flags.has('prune'), quiet: a.flags.has('quiet') });
};

// ---------------------------------------------------------------- pull

export const pull: GitCommand = (ctx, args) => {
  const a = parseArgs('pull', args, { flags: { rebase: 'r', 'ff-only': '', 'no-ff': '', quiet: 'q' } });
  const repo = ctx.repo;
  const noRebase = args.includes('--no-rebase');
  if (repo.op) {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'op-in-progress' });
    throw new GitError(
      repo.op.kind === 'merge'
        ? 'error: You have not concluded your merge (MERGE_HEAD exists).\nhint: Please, commit your changes before merging.\nfatal: Exiting because of unfinished merge.'
        : `error: Pulling is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm <file>'\nhint: as appropriate to mark resolution and make a commit.\nfatal: Exiting because of an unresolved conflict.`,
    );
  }
  const cur = currentBranch(repo);
  let remoteName = a.positional[0];
  let branchName = a.positional[1];
  if (!remoteName) {
    const up = cur ? repo.upstreams.get(cur) : undefined;
    if (!up) {
      ctx.events.push({ type: 'refused', repo: repo.id, code: 'no-upstream' });
      throw new GitError(
        'There is no tracking information for the current branch.\nPlease specify which branch you want to merge with.\nSee git-pull(1) for details.\n\n' +
          '    git pull <remote> <branch>\n\nIf you wish to set tracking information for this branch you can do so with:\n\n' +
          `    git branch --set-upstream-to=origin/<branch> ${cur ?? 'main'}\n`,
        1,
      );
    }
    remoteName = up.remote;
    branchName = shortRef(up.merge);
  }
  if (!branchName) branchName = cur ?? 'main';

  doFetch(ctx, remoteName);
  const targetRef = `refs/remotes/${remoteName}/${branchName}`;
  const target = repo.refs.get(targetRef);
  if (!target) throw new GitError(`fatal: couldn't find remote ref ${branchName}`, 1);
  const url = repo.remotes.get(remoteName)!.url;

  const head = headHash(repo);
  if (!head) {
    // branch ainda sem commits: o pull vira um checkout do remoto
    repo.index = { ...getCommit(repo, target).tree };
    repo.worktree = { ...repo.index };
    updateRef(ctx, repo.head.kind === 'branch' ? repo.head.ref : heads('main'), target, `pull: fast-forward`);
    return;
  }
  if (isAncestor(repo, target, head)) {
    ctx.out.push('Already up to date.');
    return;
  }
  const fastForward = isAncestor(repo, head, target);
  const label = `${remoteName}/${branchName}`;
  const cfgRebase = repo.config.get('pull.rebase');
  const ffOnly = a.flags.has('ff-only') || repo.config.get('pull.ff') === 'only';
  const wantRebase = a.flags.has('rebase') || (!noRebase && cfgRebase === 'true');
  const wantMerge = noRebase || a.flags.has('no-ff') || (!a.flags.has('rebase') && cfgRebase === 'false');

  if (fastForward) {
    doMerge(ctx, { theirs: target, label, message: '', ...(a.flags.has('no-ff') ? { noFf: true } : {}) });
    return;
  }
  if (ffOnly && !wantRebase && !wantMerge) {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'divergent-pull' });
    throw new GitError(
      "hint: Diverging branches can't be fast-forwarded, you need to either:\nhint:\nhint: \tgit merge --no-ff\nhint:\nhint: or:\nhint:\nhint: \tgit rebase\nhint:\nfatal: Not possible to fast-forward, aborting.",
    );
  }
  if (wantRebase) {
    startRebase(ctx, target, target);
    return;
  }
  if (!wantMerge) {
    ctx.events.push({ type: 'refused', repo: repo.id, code: 'divergent-pull' });
    throw new GitError(
      [
        'hint: You have divergent branches and need to specify how to reconcile them.',
        'hint: You can do so by running one of the following commands sometime before',
        'hint: your next pull:',
        'hint:',
        'hint:   git config pull.rebase false  # merge',
        'hint:   git config pull.rebase true   # rebase',
        'hint:   git config pull.ff only       # fast-forward only',
        'hint:',
        'hint: You can replace "git config" with "git config --global" to set a default',
        'hint: preference for all repositories. You can also pass --rebase, --no-rebase,',
        'hint: or --ff-only on the command line to override the configured default per',
        'hint: invocation.',
        'fatal: Need to specify how to reconcile divergent branches.',
      ].join('\n'),
    );
  }
  let message = `Merge branch '${branchName}' of ${prettyUrl(url)}`;
  if (cur && cur !== 'main' && cur !== 'master') message += ` into ${cur}`;
  doMerge(ctx, { theirs: target, label: target, message });
};

// ---------------------------------------------------------------- push

export const push: GitCommand = (ctx, args) => {
  const a = parseArgs('push', args, {
    flags: { 'set-upstream': 'u', force: 'f', 'force-with-lease': '', delete: 'd', tags: '', quiet: 'q' },
  });
  const repo = ctx.repo;
  const cur = currentBranch(repo);
  const remoteName = a.positional[0] ?? (cur ? repo.upstreams.get(cur)?.remote : undefined) ?? 'origin';
  const remote = remoteOf(ctx, remoteName);
  let specs = a.positional.slice(1);

  if (!specs.length) {
    if (!cur)
      throw new GitError(
        'fatal: You are not currently on a branch.\nTo push the history leading to the current (detached HEAD)\nstate now, use\n\n    git push origin HEAD:<name-of-remote-branch>\n',
      );
    const up = repo.upstreams.get(cur);
    if (!up && !a.flags.has('set-upstream')) {
      ctx.events.push({ type: 'refused', repo: repo.id, code: 'no-upstream' });
      throw new GitError(
        `fatal: The current branch ${cur} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n` +
          `    git push --set-upstream ${remoteName} ${cur}\n\n` +
          "To have this happen automatically for branches without a tracking\nupstream, see 'push.autoSetupRemote' in 'git help config'.\n",
      );
    }
    specs = [up ? `${cur}:${shortRef(up.merge)}` : cur];
  }

  const rows: Parameters<typeof refTable>[0] = [];
  const results: { ref: string; old: Hash | null; new: Hash | null; result: PushRefResult }[] = [];
  const remoteMsgs: string[] = [];
  const rctx = subCtx(ctx, remote.repo);
  let rejectedReason = null as 'fetch first' | 'non-fast-forward' | null;
  let failed = false;
  const isGitLab = /gitlab/.test(remote.url);

  for (let spec of specs) {
    let force = a.flags.has('force');
    if (spec.startsWith('+')) {
      force = true;
      spec = spec.slice(1);
    }
    const [srcRaw, dstRaw] = spec.includes(':') ? (spec.split(':') as [string, string]) : [spec, spec];
    const del = a.flags.has('delete') || srcRaw === '';
    const dstName = (del && a.flags.has('delete') ? srcRaw : dstRaw).replace(/^refs\/heads\//, '');
    const srcName = srcRaw === 'HEAD' ? (cur ?? 'HEAD') : srcRaw;
    const dstRef = heads(dstName);
    const old = remote.repo.refs.get(dstRef) ?? null;
    const trackingRef = `refs/remotes/${remoteName}/${dstName}`;

    if (del) {
      if (!old) {
        ctx.out.push(`error: unable to delete '${dstName}': remote ref does not exist`);
        failed = true;
        continue;
      }
      updateRef(rctx, dstRef, null, 'push: delete');
      updateRef(ctx, trackingRef, null, 'update by push');
      rows.push({ flag: '-', summary: '[deleted]', from: dstName, to: '' });
      results.push({ ref: dstRef, old, new: null, result: 'deleted' });
      continue;
    }

    const next = srcRaw === 'HEAD' ? requireHead(repo) : (repo.refs.get(heads(srcName)) ?? null);
    if (!next)
      throw new GitError(
        `error: src refspec ${srcName} does not match any\nerror: failed to push some refs to '${remote.url}'`,
        1,
      );
    const pushRow = (flag: string, summary: string, suffix?: string) =>
      rows.push({ flag, summary, from: srcName, to: dstName, ...(suffix ? { suffix } : {}) });

    if (old === next) {
      results.push({ ref: dstRef, old, new: next, result: 'up-to-date' });
      continue;
    }
    let result: PushRefResult;
    if (!old) result = 'new';
    else if (repo.objects.has(old) && isAncestor(repo, old, next)) result = 'ok';
    else if (!force && !a.flags.has('force-with-lease'))
      result = repo.objects.has(old) ? 'rejected-non-fast-forward' : 'rejected-fetch-first';
    else if (a.flags.has('force-with-lease') && !force && (repo.refs.get(trackingRef) ?? null) !== old)
      result = 'rejected-stale';
    else if (remote.repo.protectedBranches.has(dstName)) result = 'rejected-protected';
    else result = 'forced';

    results.push({ ref: dstRef, old, new: next, result });
    if (result.startsWith('rejected')) {
      failed = true;
      if (result === 'rejected-protected') {
        remoteMsgs.push(
          `remote: GitLab: You are not allowed to force push code to a protected branch on this project.`,
        );
        rows.push({
          flag: '!',
          summary: '[remote rejected]',
          from: srcName,
          to: dstName,
          suffix: '(pre-receive hook declined)',
        });
      } else {
        const why =
          result === 'rejected-stale'
            ? 'stale info'
            : result === 'rejected-fetch-first'
              ? 'fetch first'
              : 'non-fast-forward';
        if (result === 'rejected-fetch-first') rejectedReason = 'fetch first';
        else if (result === 'rejected-non-fast-forward') rejectedReason = 'non-fast-forward';
        rows.push({ flag: '!', summary: '[rejected]', from: srcName, to: dstName, suffix: `(${why})` });
      }
      continue;
    }

    const copied = transfer(repo, remote.repo, [next]);
    if (copied.length)
      ctx.events.push({
        type: 'objects-transferred',
        from: repo.id,
        to: remote.repo.id,
        hashes: copied,
        via: 'push',
      });
    updateRef(rctx, dstRef, next, result === 'forced' ? 'push (forced)' : 'push');
    updateRef(ctx, trackingRef, next, 'update by push');
    if (result === 'new') {
      pushRow('*', '[new branch]');
      if (isGitLab) {
        remoteMsgs.push(
          'remote: ',
          `remote: To create a merge request for ${dstName}, visit:`,
          `remote:   ${webUrl(remote.url)}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${dstName}`,
          'remote: ',
        );
      }
    } else if (result === 'forced') pushRow('+', `${short(old!)}...${short(next)}`, '(forced update)');
    else pushRow(' ', `${short(old!)}..${short(next)}`);

    if (a.flags.has('set-upstream')) {
      repo.upstreams.set(srcName, { remote: remoteName, merge: dstRef });
    }
  }

  ctx.events.push({ type: 'push', from: repo.id, to: remote.repo.id, refs: results });

  if (!rows.length && !failed) {
    ctx.out.push('Everything up-to-date');
    return;
  }
  ctx.out.push(...remoteMsgs);
  if (rows.length) ctx.out.push(`To ${remote.url}`, ...refTable(rows, 'push'));
  if (a.flags.has('set-upstream') && !failed) {
    for (const spec of specs) {
      const src = spec.replace(/^\+/, '').split(':')[0]!;
      const name = src === 'HEAD' ? cur : src;
      if (name)
        ctx.out.push(
          `branch '${name}' set up to track '${remoteName}/${shortRef(repo.upstreams.get(name)?.merge ?? name)}'.`,
        );
    }
  }
  if (failed) {
    ctx.out.push(`error: failed to push some refs to '${remote.url}'`);
    if (rejectedReason === 'fetch first') {
      ctx.out.push(
        'hint: Updates were rejected because the remote contains work that you do not',
        'hint: have locally. This is usually caused by another repository pushing to',
        'hint: the same ref. If you want to integrate the remote changes, use',
        "hint: 'git pull' before pushing again.",
        "hint: See the 'Note about fast-forwards' in 'git push --help' for details.",
      );
    } else if (rejectedReason === 'non-fast-forward') {
      ctx.out.push(
        'hint: Updates were rejected because the tip of your current branch is behind',
        'hint: its remote counterpart. If you want to integrate the remote changes,',
        "hint: use 'git pull' before pushing again.",
        "hint: See the 'Note about fast-forwards' in 'git push --help' for details.",
      );
    }
    ctx.exitCode = 1;
  }
};
