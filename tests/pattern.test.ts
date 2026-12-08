import { describe, expect, it } from 'vitest';
import {
  extractExistingMaxSeq,
  formatDateYMD,
  formatFileName,
  formatFolderName,
  sanitizeWindowsName,
} from '../src/core/pattern';

describe('pattern engine & sanitization', () => {
  it('formats hierarchical filenames with tokens and padding', () => {
    const out = formatFileName('{code}.{seq:03}_{orig}_{tag}{ext}', {
      code: '3.1.1',
      className: 'Acct-4491',
      seq: 7,
      defaultPadding: 1,
      orig: 'jan_statement',
      tag: 'FY26',
      mtimeMs: new Date(2026, 2, 15).getTime(),
      ext: '.pdf',
    });

    expect(out).toBe('3.1.1.007_jan_statement_FY26.pdf');
  });

  it('cleans up redundant separators when optional {tag} is empty', () => {
    const out = formatFileName('{code}.{seq}_{orig}_{tag}{ext}', {
      code: '3.1',
      className: 'SBI',
      seq: 2,
      defaultPadding: 1,
      orig: 'stmt',
      tag: '',
      mtimeMs: Date.now(),
      ext: '.pdf',
    });

    expect(out).toBe('3.1.2_stmt.pdf');
  });

  it('sanitizes Windows-illegal characters and reserved device names', () => {
    expect(sanitizeWindowsName('A:B/C*D?"<E>|F.')).toBe('A-B-C-D---E--F');
    expect(sanitizeWindowsName('CON.txt')).toBe('CON_.txt');
    expect(sanitizeWindowsName('nul')).toBe('nul_');
    expect(formatFolderName('{code} {name}', { code: '3.1', index: 1, name: 'Bank:SBI' })).toBe(
      '3.1 Bank-SBI'
    );
  });

  it('extracts existing max sequence without matching sibling prefixes like 3.1.10', () => {
    const existing = [
      '3.1.1.1_jan.pdf',
      '3.1.1.04_apr.pdf',
      '3.1.10.99_other_node.pdf',
      'unrelated.txt',
    ];
    expect(extractExistingMaxSeq(existing, '3.1.1')).toBe(4);
    expect(extractExistingMaxSeq(existing, '3.2')).toBe(0);
  });

  it('extracts sequence from custom file blocks with leading {seq} or numeric fields before {seq}', () => {
    expect(
      extractExistingMaxSeq(
        ['3.1-2026-01_doc.pdf', '3.1-2026-03_doc.pdf'],
        '3.1',
        [
          { id: 'n', kind: 'number' },
          { id: 't1', kind: 'text', value: '-' },
          { id: 'f', kind: 'field', key: 'year', label: 'Year' },
          { id: 't2', kind: 'text', value: '-' },
          { id: 's', kind: 'seq', padding: 2 },
          { id: 't3', kind: 'text', value: '_' },
          { id: 'o', kind: 'orig' },
        ],
        '.'
      )
    ).toBe(3);

    expect(
      extractExistingMaxSeq(
        ['04_stmt.pdf', '02_prev.pdf'],
        '1.1',
        [
          { id: 's', kind: 'seq', padding: 2 },
          { id: 't', kind: 'text', value: '_' },
          { id: 'o', kind: 'orig' },
        ],
        '.'
      )
    ).toBe(4);
  });

  it('never returns a bare extension like ".pdf" when optional stem tokens are empty', () => {
    const out = formatFileName('{tag}{ext}', {
      code: '2.1',
      className: 'Docs',
      seq: 3,
      defaultPadding: 1,
      orig: '',
      tag: '',
      mtimeMs: Date.now(),
      ext: '.pdf',
    });
    expect(out).toBe('2.1.3.pdf');

    expect(
      formatFileName('{code}.{seq}_{orig}{ext}', {
        code: '4.1',
        className: 'Budgets',
        seq: 3,
        defaultPadding: 1,
        orig: '',
        tag: '',
        mtimeMs: Date.now(),
        ext: '.pdf',
      })
    ).toBe('4.1.3.pdf');

    expect(
      formatFileName('{code}.{seq}.{orig}{ext}', {
        code: '4.1',
        className: 'Budgets',
        seq: 3,
        defaultPadding: 1,
        orig: '',
        tag: '',
        mtimeMs: Date.now(),
        ext: '.pdf',
      })
    ).toBe('4.1.3.pdf');
  });

  it('prevents token double-expansion, NaN dates, bare truncation stems, and preserves orig double underscores', () => {
    expect(
      formatFolderName('{code} {name}', {
        code: '1',
        index: 1,
        name: 'Test {class}',
      })
    ).toBe('1 Test {class}');

    expect(
      formatFileName('{code}.{seq}_{tag}_{orig}{ext}', {
        code: '1',
        className: 'Docs',
        seq: 1,
        defaultPadding: 1,
        orig: 'my__tpl_{date}',
        tag: '',
        mtimeMs: 0,
        ext: '.txt',
      })
    ).toBe('1.1_my__tpl_{date}.txt');

    expect(formatDateYMD(Number.NaN)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sanitizeWindowsName(`${'.'.repeat(241)}.txt`, 'fallback.txt')).toBe(
      'fallback.txt'
    );
    expect(sanitizeWindowsName('   ', 'bad/name.')).toBe('bad-name');

    expect(
      extractExistingMaxSeq(
        ['1.1_stmt.pdf'],
        '1',
        [
          { id: 'f', kind: 'field', key: 'year', label: 'Year' },
          { id: 't1', kind: 'text', value: '-' },
          { id: 'n', kind: 'number', padding: 1 },
          { id: 't2', kind: 'text', value: '_' },
          { id: 'o', kind: 'orig' },
        ],
        '.'
      )
    ).toBe(1);
  });
});
