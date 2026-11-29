import { describe, expect, it } from 'vitest';
import { sha1 } from '../src/engine/sha1';
import { diffstat, mergeContent, mergeTrees, toLines } from '../src/engine/text';
import { parseLine } from '../src/engine/shell';

describe('sha1', () => {
  it('bate com os vetores de teste conhecidos', () => {
    expect(sha1('abc')).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(sha1('')).toBe('da39a3ee5e6b4b0d3255bfef95601890afd80709');
    // hash de blob vazio do Git
    expect(sha1('blob 0\0')).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
  });

  it('funciona com textos que cruzam o limite de bloco e com acentos', () => {
    expect(sha1('a'.repeat(64))).toBe('0098ba824b5c16427bd7a1122a5a442a25ec644d');
    expect(sha1('ação')).toHaveLength(40);
  });
});

describe('merge de 3 vias', () => {
  const base = 'app: loja\nporta: 3000\ndebug: false\n';

  it('junta mudanças em linhas diferentes sem conflito', () => {
    const ours = 'app: loja\nporta: 3000\ndebug: true\n';
    const theirs = 'app: mercado\nporta: 3000\ndebug: false\n';
    const r = mergeContent(base, ours, theirs, { ours: 'HEAD', theirs: 'x' });
    expect(r.conflict).toBe(false);
    expect(r.content).toBe('app: mercado\nporta: 3000\ndebug: true\n');
  });

  it('gera marcadores do Git quando a mesma linha muda dos dois lados', () => {
    const r = mergeContent(base, base.replace('3000', '5000'), base.replace('3000', '8080'), {
      ours: 'HEAD',
      theirs: 'a7c41e2',
    });
    expect(r.conflict).toBe(true);
    expect(toLines(r.content)).toEqual([
      'app: loja',
      '<<<<<<< HEAD',
      'porta: 5000',
      '=======',
      'porta: 8080',
      '>>>>>>> a7c41e2',
      'debug: false',
    ]);
  });

  it('mudança idêntica dos dois lados não é conflito', () => {
    const same = base.replace('3000', '8080');
    expect(mergeContent(base, same, same, { ours: 'HEAD', theirs: 'x' }).conflict).toBe(false);
  });

  it('detecta modify/delete e add/add', () => {
    const r = mergeTrees(
      { a: 'x\n' },
      { a: 'y\n', n: 'um\n' },
      { n: 'dois\n' },
      { ours: 'HEAD', theirs: 'b' },
    );
    expect(r.conflicts.map((c) => [c.path, c.kind])).toEqual([
      ['a', 'modify/delete'],
      ['n', 'add/add'],
    ]);
    expect(r.worktree.a).toBe('y\n');
    expect(r.index.a).toBeUndefined();
  });
});

describe('diffstat', () => {
  it('formata como o Git', () => {
    expect(diffstat({}, { 'login.html': 'a\nb\n' }, { perFile: false })).toEqual([
      ' 1 file changed, 2 insertions(+)',
      ' create mode 100644 login.html',
    ]);
    expect(diffstat({ c: 'a\n' }, { c: 'b\n' }, { perFile: true })).toEqual([
      ' c | 2 +-',
      ' 1 file changed, 1 insertion(+), 1 deletion(-)',
    ]);
  });
});

describe('shell', () => {
  it('entende aspas, && e redirecionamento', () => {
    const cmds = parseLine(`echo "porta: 8080" > config.yml && git commit -am 'muda porta'`);
    expect(cmds).toEqual([
      { argv: ['echo', 'porta: 8080'], redirect: { op: '>', file: 'config.yml' }, then: '&&' },
      { argv: ['git', 'commit', '-am', 'muda porta'], then: null },
    ]);
  });
});
