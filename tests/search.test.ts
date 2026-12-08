import { describe, expect, it } from 'vitest';
import { addClassNode, createDefaultWorkspace } from '../src/core/hierarchy';
import {
  buildClassSearchOptions,
  filterClassOptions,
  filterStagedFiles,
  getVisibleTreeNodeIds,
  type ClassSearchOption,
} from '../src/core/search';
import type { StagedFile } from '../src/core/types';

function makeTreeWorkspace() {
  const ws = createDefaultWorkspace('L:\\Vault');
  ws.tree = addClassNode(ws.tree, null, {
    id: 'n1',
    index: 1,
    name: 'Tax',
    folderPattern: null,
    filePattern: null,
    seqPadding: 1,
  });
  ws.tree = addClassNode(ws.tree, null, {
    id: 'n2',
    index: 2,
    name: 'GSTR',
    folderPattern: null,
    filePattern: null,
    seqPadding: 1,
  });
  ws.tree = addClassNode(ws.tree, 'n2', {
    id: 'n21',
    index: 1,
    name: 'JSON',
    folderPattern: null,
    filePattern: null,
    seqPadding: 1,
  });
  ws.tree = addClassNode(ws.tree, 'n2', {
    id: 'n22',
    index: 2,
    name: 'PDF',
    folderPattern: null,
    filePattern: null,
    seqPadding: 1,
  });
  return ws;
}

describe('search & filter helpers', () => {
  it('builds hierarchical class options and filters across code and breadcrumb', () => {
    const ws = makeTreeWorkspace();
    const options = buildClassSearchOptions(ws.tree, '.');

    expect(options.map((o) => `${o.code}:${o.name}`)).toEqual([
      '1:Tax',
      '2:GSTR',
      '2.1:JSON',
      '2.2:PDF',
    ]);

    expect(filterClassOptions(options, 'gstr json').map((o) => o.nodeId)).toEqual(['n21']);
    expect(filterClassOptions(options, '2.2').map((o) => o.nodeId)).toEqual(['n22']);
  });

  it('keeps matching nodes and their ancestor chain visible in the class tree', () => {
    const ws = makeTreeWorkspace();
    expect(getVisibleTreeNodeIds(ws.tree, '')).toBeNull();

    const visible = getVisibleTreeNodeIds(ws.tree, 'json');
    expect(visible).not.toBeNull();
    expect(visible!.has('n21')).toBe(true);
    expect(visible!.has('n2')).toBe(true); // ancestor preserved
    expect(visible!.has('n1')).toBe(false);
    expect(visible!.has('n22')).toBe(false);
  });

  it('filters staged files by filename, extension (.zip/.rar), source folder, or assigned class', () => {
    const ws = makeTreeWorkspace();
    const options = buildClassSearchOptions(ws.tree, '.');
    const byId: Record<string, ClassSearchOption> = {};
    for (const o of options) byId[o.nodeId] = o;

    const files: StagedFile[] = [
      {
        id: 'f1',
        sourcePath: 'C:\\Inbox\\Exports\\returns.zip',
        originalName: 'returns',
        ext: '.zip',
        targetNodeId: 'n21',
        sizeBytes: 100,
        mtimeMs: 1,
      },
      {
        id: 'f2',
        sourcePath: 'C:\\Inbox\\Archives\\backup.rar',
        originalName: 'backup',
        ext: '.rar',
        targetNodeId: 'n1',
        sizeBytes: 200,
        mtimeMs: 1,
      },
      {
        id: 'f3',
        sourcePath: 'C:\\Inbox\\Docs\\summary.pdf',
        originalName: 'summary',
        ext: '.pdf',
        targetNodeId: 'n22',
        fieldValues: { year: '2026' },
        sizeBytes: 300,
        mtimeMs: 1,
      },
    ];

    expect(filterStagedFiles(files, '.zip', byId).map((f) => f.id)).toEqual(['f1']);
    expect(filterStagedFiles(files, 'archives rar', byId).map((f) => f.id)).toEqual(['f2']);
    expect(filterStagedFiles(files, 'gstr pdf 2026', byId).map((f) => f.id)).toEqual(['f3']);
  });

  it('matches multi-token ancestor + child queries in getVisibleTreeNodeIds', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'bank',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'bank', {
      id: 'sbi',
      index: 1,
      name: 'SBI',
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const visible = getVisibleTreeNodeIds(ws.tree, 'bank sbi', '.');
    expect(visible).not.toBeNull();
    expect(visible?.has('bank')).toBe(true);
    expect(visible?.has('sbi')).toBe(true);
  });
});
