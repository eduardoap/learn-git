import { GitError } from '../repo';
import type { GitCommand, GitCtx } from './context';
import { cherryPick, merge, rebase, revert } from './integrate';
import * as local from './local';
import { clone, config, fetch, pull, push, remoteCmd } from './remote';

export const GIT_COMMANDS: Record<string, GitCommand> = {
  init: local.init,
  status: local.status,
  add: local.add,
  rm: local.rm,
  commit: local.commit,
  log: local.log,
  show: local.show,
  reflog: local.reflog,
  'cat-file': local.catFile,
  'rev-parse': local.revParse,
  diff: local.diff,
  branch: local.branch,
  switch: local.switchCmd,
  checkout: local.checkout,
  reset: local.reset,
  restore: local.restore,
  merge,
  rebase,
  'cherry-pick': cherryPick,
  revert,
  clone,
  remote: remoteCmd,
  config,
  fetch,
  pull,
  push,
};

/** comandos que funcionam sem repositório */
export const NO_REPO = new Set(['clone', 'init', 'config']);

export function runGit(ctx: GitCtx, args: string[]) {
  const [name, ...rest] = args;
  if (!name || name === '--help' || name === 'help') {
    ctx.out.push(
      'usage: git <command> [<args>]',
      '',
      'Comandos disponíveis no simulador:',
      `  ${Object.keys(GIT_COMMANDS).sort().join(', ')}`,
    );
    return;
  }
  if (name === '--version' || name === 'version') {
    ctx.out.push('git version 2.52.0 (git-colab)');
    return;
  }
  const cmd = GIT_COMMANDS[name];
  if (!cmd) throw new GitError(`git: '${name}' is not a git command. See 'git --help'.`, 1);
  cmd(ctx, rest);
}
