// Shell mínimo do terminal de cada usuário: tokenização com aspas, &&, ;, > e >>,
// e os comandos de arquivo que um tutorial de Git precisa.

import { GitError } from './repo';
import { fromLines, toLines } from './text';
import type { Files } from './types';

export interface ShellCommand {
  argv: string[];
  redirect?: { op: '>' | '>>'; file: string };
  /** como este comando se liga ao próximo */
  then: '&&' | '||' | ';' | null;
}

/** Quebra uma linha em comandos, respeitando aspas simples e duplas. */
export function parseLine(line: string): ShellCommand[] {
  const commands: ShellCommand[] = [];
  let argv: string[] = [];
  let redirect: ShellCommand['redirect'];
  let pendingRedirect: '>' | '>>' | null = null;
  let token = '';
  let inToken = false;
  let i = 0;

  const endToken = () => {
    if (!inToken) return;
    if (pendingRedirect) {
      redirect = { op: pendingRedirect, file: token };
      pendingRedirect = null;
    } else argv.push(token);
    token = '';
    inToken = false;
  };
  const endCommand = (then: ShellCommand['then']) => {
    endToken();
    if (pendingRedirect) throw new GitError("bash: syntax error near unexpected token `newline'", 2);
    if (argv.length) commands.push({ argv, ...(redirect ? { redirect } : {}), then });
    else if (then) throw new GitError(`bash: syntax error near unexpected token \`${then}'`, 2);
    argv = [];
    redirect = undefined;
  };

  while (i < line.length) {
    const ch = line[i]!;
    if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) throw new GitError("bash: unexpected EOF while looking for matching `''", 2);
      token += line.slice(i + 1, end);
      inToken = true;
      i = end + 1;
    } else if (ch === '"') {
      i++;
      inToken = true;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length && '"\\$`'.includes(line[i + 1]!)) {
          token += line[i + 1];
          i += 2;
        } else token += line[i++];
      }
      if (line[i] !== '"') throw new GitError('bash: unexpected EOF while looking for matching `"\'', 2);
      i++;
    } else if (ch === '\\' && i + 1 < line.length) {
      token += line[i + 1];
      inToken = true;
      i += 2;
    } else if (/\s/.test(ch)) {
      endToken();
      i++;
    } else if (ch === '&' && line[i + 1] === '&') {
      endCommand('&&');
      i += 2;
    } else if (ch === ';') {
      endCommand(';');
      i++;
    } else if (ch === '>') {
      endToken();
      pendingRedirect = line[i + 1] === '>' ? '>>' : '>';
      i += pendingRedirect.length;
    } else if (ch === '|' && line[i + 1] === '|') {
      endCommand('||');
      i += 2;
    } else if (ch === '|') {
      throw new GitError('bash: pipes (|) não são suportados no simulador', 2);
    } else if (ch === '#' && !inToken) {
      break;
    } else {
      token += ch;
      inToken = true;
      i++;
    }
  }
  endCommand(null);
  return commands;
}

export interface ShellIO {
  out: string[];
  /** stdout que vai para um arquivo quando há redirecionamento */
  stdout: string[];
  exitCode?: number;
  /** pedidos para a UI */
  ui: { edit?: string; clear?: boolean };
}

export const SHELL_COMMANDS = [
  'ls',
  'cat',
  'echo',
  'touch',
  'rm',
  'mv',
  'mkdir',
  'sed',
  'cd',
  'pwd',
  'edit',
  'clear',
  'help',
  'undo',
];

/** Executa um comando de arquivo sobre a cópia de trabalho. */
export function runShell(argv: string[], files: Files | null, io: ShellIO, cwd: string) {
  const [cmd, ...args] = argv as [string, ...string[]];
  const need = () => {
    if (!files)
      throw new GitError(`${cmd}: este PC ainda não tem o projeto. Rode "git clone <url>" primeiro.`, 1);
    return files;
  };
  const missing = (p: string) => new GitError(`${cmd}: ${p}: No such file or directory`, 1);

  switch (cmd) {
    case 'pwd':
      io.stdout.push(cwd);
      return;
    case 'cd':
    case 'mkdir':
      return;
    case 'clear':
      io.ui.clear = true;
      return;
    case 'ls': {
      const f = files ?? {};
      const showAll = args.includes('-a') || args.includes('-la');
      const target = args.find((x) => !x.startsWith('-'));
      const names = new Set<string>();
      for (const p of Object.keys(f)) {
        if (target) {
          if (p === target) names.add(p);
          else if (p.startsWith(`${target.replace(/\/$/, '')}/`))
            names.add(p.slice(target.replace(/\/$/, '').length + 1).split('/')[0]!);
        } else names.add(p.includes('/') ? `${p.split('/')[0]}/` : p);
      }
      if (target && !names.size)
        throw new GitError(`ls: cannot access '${target}': No such file or directory`, 2);
      const list = [...names].sort();
      if (showAll && files) list.unshift('.', '..', '.git/');
      if (list.length) io.stdout.push(list.join('  '));
      return;
    }
    case 'cat': {
      const f = need();
      if (!args.length) throw new GitError('cat: missing file operand', 1);
      for (const p of args) {
        const c = f[p];
        if (c === undefined) throw missing(p);
        io.stdout.push(...toLines(c));
      }
      return;
    }
    case 'echo': {
      const noNewline = args[0] === '-n';
      const interpret = args[0] === '-e';
      let text = (noNewline || interpret ? args.slice(1) : args).join(' ');
      if (interpret) text = text.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      io.stdout.push(...text.split('\n'));
      if (noNewline) io.stdout.push('\u0000nonl');
      return;
    }
    case 'touch': {
      const f = need();
      for (const p of args) if (f[p] === undefined) f[p] = '';
      return;
    }
    case 'rm': {
      const f = need();
      const recursive = args.some((x) => /^-\w*r/.test(x));
      const force = args.some((x) => /^-\w*f/.test(x));
      for (const p of args.filter((x) => !x.startsWith('-'))) {
        const matched = Object.keys(f).filter(
          (k) => k === p || (recursive && k.startsWith(`${p.replace(/\/$/, '')}/`)),
        );
        if (!matched.length && !force)
          throw new GitError(`rm: cannot remove '${p}': No such file or directory`, 1);
        for (const k of matched) delete f[k];
      }
      return;
    }
    case 'mv': {
      const f = need();
      const [from, to] = args;
      if (!from || !to) throw new GitError('mv: missing file operand', 1);
      const c = f[from];
      if (c === undefined) throw new GitError(`mv: cannot stat '${from}': No such file or directory`, 1);
      delete f[from];
      f[to] = c;
      return;
    }
    case 'sed': {
      const f = need();
      const inPlace = args.includes('-i');
      const rest = args.filter((x) => x !== '-i');
      const [script, ...paths] = rest;
      const m = script ? /^s(.)(.*?)\1(.*?)\1([gi]*)$/s.exec(script) : null;
      if (!m) throw new GitError(`sed: -e expression #1: o simulador entende só 's/antigo/novo/[g]'`, 1);
      const re = new RegExp(m[2]!, m[4]!.includes('g') ? 'g' : '');
      for (const p of paths) {
        const c = f[p];
        if (c === undefined) throw new GitError(`sed: can't read ${p}: No such file or directory`, 2);
        const lines = toLines(c).map((l) => l.replace(re, m[3]!.replace(/\\\//g, '/').replace(/&/g, '$&')));
        if (inPlace) f[p] = fromLines(lines);
        else io.stdout.push(...lines);
      }
      return;
    }
    case 'edit': {
      need();
      const p = args[0];
      if (!p) throw new GitError('edit: informe o arquivo, ex.: edit config.yml', 1);
      io.ui.edit = p;
      return;
    }
    case 'help':
      io.stdout.push(
        'Comandos de arquivo: ls, cat, echo "texto" > arq, echo "texto" >> arq, touch, rm, mv,',
        "  sed -i 's/antigo/novo/' arq, edit arq (abre o editor)",
        'Git: git <comando> (git help lista os comandos suportados)',
        'Simulador: undo (desfaz o último comando), clear',
      );
      return;
    default:
      throw new GitError(`bash: ${cmd}: command not found`, 127);
  }
}

/** Aplica o redirecionamento (> ou >>) de um comando no arquivo. */
export function applyRedirect(
  files: Files,
  redirect: NonNullable<ShellCommand['redirect']>,
  stdout: string[],
) {
  const noNewline = stdout.at(-1) === '\u0000nonl';
  const lines = noNewline ? stdout.slice(0, -1) : stdout;
  let text = lines.join('\n');
  if (!noNewline && lines.length) text += '\n';
  if (redirect.op === '>') files[redirect.file] = text;
  else {
    const prev = files[redirect.file] ?? '';
    files[redirect.file] = prev && !prev.endsWith('\n') ? `${prev}\n${text}` : prev + text;
  }
}
