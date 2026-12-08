import { describe, expect, it } from 'vitest';
import {
  addClassNode,
  buildTreeFolderIndex,
  computeNodeCode,
  createDefaultWorkspace,
  deleteClassNode,
  moveClassNode,
  resolveEffectivePatterns,
  resolveNodeFolderSegments,
  updateClassNode,
} from '../src/core/hierarchy';

describe('hierarchy engine', () => {
  it('computes multi-level hierarchical decimal codes and default schema folder chains', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'cat',
      index: 2,
      name: 'Records',
      schemaId: 'schema-default',
      fieldValues: { name: 'Records' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'cat', {
      id: 'sub',
      index: 1,
      name: 'Group A',
      fieldValues: { name: 'Group A' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'sub', {
      id: 'leaf',
      index: 3,
      name: 'Item 3',
      fieldValues: { name: 'Item 3' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    expect(computeNodeCode(ws.tree, 'cat')).toBe('2');
    expect(computeNodeCode(ws.tree, 'sub')).toBe('2.1');
    expect(computeNodeCode(ws.tree, 'leaf')).toBe('2.1.3');
    expect(resolveNodeFolderSegments(ws, 'leaf')).toEqual([
      '2. Records',
      '2.1 Group A',
      '2.1.3 Item 3',
    ]);
  });

  it('inherits and overrides legacy patterns when no schemas are attached', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.schemas = [];
    ws.tree = addClassNode(ws.tree, null, {
      id: 'cat',
      index: 2,
      name: 'Records',
      folderPattern: '{code}.{name}',
      filePattern: '{code}_{seq}_{orig}{ext}',
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'cat', {
      id: 'sub',
      index: 1,
      name: 'GroupA',
      folderPattern: null,
      filePattern: null,
      seqPadding: 3,
    });

    expect(resolveEffectivePatterns(ws, 'sub')).toEqual({
      folderPattern: '{code}.{name}',
      filePattern: '{code}_{seq}_{orig}{ext}',
      seqPadding: 3,
    });
    expect(resolveNodeFolderSegments(ws, 'sub')).toEqual(['2.Records', '2.1.GroupA']);
  });

  it('sorts siblings by index on update and removes deleted nodes cleanly', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'a',
      index: 2,
      name: 'Second',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'b',
      index: 1,
      name: 'First',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    expect(ws.tree.map((n) => n.id)).toEqual(['b', 'a']);

    ws.tree = updateClassNode(ws.tree, 'b', { index: 5 });
    expect(ws.tree.map((n) => n.id)).toEqual(['a', 'b']);

    ws.tree = deleteClassNode(ws.tree, 'a');
    expect(ws.tree.map((n) => n.id)).toEqual(['b']);
  });

  it('reorders siblings and reparents nodes cleanly while renumbering indexes', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c2',
      index: 2,
      name: 'GST',
      schemaId: 'schema-default',
      fieldValues: { name: 'GST' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'c1', {
      id: 's1',
      index: 1,
      name: 'SBI',
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Drag GST before Bank -> GST becomes 1, Bank becomes 2
    ws.tree = moveClassNode(ws.tree, 'c2', null, {
      placement: 'before',
      targetSiblingId: 'c1',
    });
    expect(ws.tree.map((n) => `${n.index}:${n.id}`)).toEqual(['1:c2', '2:c1']);

    // Guard dropping parent Bank inside its own child SBI
    const guarded = moveClassNode(ws.tree, 'c1', 's1', { placement: 'inside' });
    expect(guarded).toBe(ws.tree);

    // Move SBI inside GST -> code becomes 1.1
    ws.tree = moveClassNode(ws.tree, 's1', 'c2', { placement: 'inside' });
    expect(computeNodeCode(ws.tree, 's1')).toBe('1.1');
  });

  it('builds single-pass tree folder index matching resolveNodeFolderSegments', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'Bank',
      schemaId: 'schema-default',
      fieldValues: { name: 'Bank' },
      folderPattern: '{code}_{name}',
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'c1', {
      id: 's1',
      index: 2,
      name: 'SBI',
      fieldValues: { name: 'SBI' },
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const indexed = buildTreeFolderIndex(ws, { s1: 'Custom_SBI' });
    expect(indexed.map((e) => e.node.id)).toEqual(['c1', 's1']);
    for (const entry of indexed) {
      expect(entry.folderSegments).toEqual(
        resolveNodeFolderSegments(ws, entry.node.id, { s1: 'Custom_SBI' })
      );
      expect(entry.code).toBe(computeNodeCode(ws.tree, entry.node.id, ws.codeSeparator));
    }
  });

  it('preserves sparse index slots on same-parent reorder without collapsing gaps', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c1',
      index: 1,
      name: 'Alpha',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c4',
      index: 4,
      name: 'Finance',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'c7',
      index: 7,
      name: 'Legal',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'c4', {
      id: 's1',
      index: 1,
      name: 'Bank',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, 'c4', {
      id: 's3',
      index: 3,
      name: 'Tax',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    // Drag 7 before 4 -> slots [1, 4, 7] stay [1, 4, 7] in new order [c1, c7, c4]
    ws.tree = moveClassNode(ws.tree, 'c7', null, {
      placement: 'before',
      targetSiblingId: 'c4',
    });
    expect(ws.tree.map((n) => `${n.index}:${n.id}`)).toEqual([
      '1:c1',
      '4:c7',
      '7:c4',
    ]);

    // Swap sparse children 4.1 & 4.3 -> codes remain 7.1 & 7.3 (parent c4 is now 7)
    ws.tree = moveClassNode(ws.tree, 's3', 'c4', {
      placement: 'before',
      targetSiblingId: 's1',
    });
    const movedParent = ws.tree.find((n) => n.id === 'c4')!;
    expect(movedParent.children.map((n) => `${n.index}:${n.id}`)).toEqual([
      '1:s3',
      '3:s1',
    ]);
    expect(computeNodeCode(ws.tree, 's3')).toBe('7.1');
    expect(computeNodeCode(ws.tree, 's1')).toBe('7.3');
  });

  it('keeps old parent gaps intact on cross-parent move and appends max+1 in target', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'p1',
      index: 1,
      name: 'SourceParent',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'p4',
      index: 4,
      name: 'TargetParent',
      schemaId: 'schema-default',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    for (const [id, index, name] of [
      ['a1', 1, 'One'],
      ['a2', 2, 'Two'],
      ['a4', 4, 'Four'],
    ] as const) {
      ws.tree = addClassNode(ws.tree, 'p1', {
        id,
        index,
        name,
        folderPattern: null,
        filePattern: null,
        seqPadding: 1,
      });
    }
    for (const [id, index, name] of [
      ['b1', 1, 'T1'],
      ['b4', 4, 'T4'],
    ] as const) {
      ws.tree = addClassNode(ws.tree, 'p4', {
        id,
        index,
        name,
        folderPattern: null,
        filePattern: null,
        seqPadding: 1,
      });
    }

    // Move a2 before b4 in p4 -> p1 keeps [1, 4], p4 becomes [1:b1, 4:a2, 5:b4]
    ws.tree = moveClassNode(ws.tree, 'a2', 'p4', {
      placement: 'before',
      targetSiblingId: 'b4',
    });
    const oldParent = ws.tree.find((n) => n.id === 'p1')!;
    const targetParent = ws.tree.find((n) => n.id === 'p4')!;
    expect(oldParent.children.map((n) => `${n.index}:${n.id}`)).toEqual([
      '1:a1',
      '4:a4',
    ]);
    expect(targetParent.children.map((n) => `${n.index}:${n.id}`)).toEqual([
      '1:b1',
      '4:a2',
      '5:b4',
    ]);

    // Move a4 inside p4 -> p1 keeps [1], p4 appends a4 at max + 1 = 6
    ws.tree = moveClassNode(ws.tree, 'a4', 'p4', { placement: 'inside' });
    const oldParentAfter = ws.tree.find((n) => n.id === 'p1')!;
    const targetParentAfter = ws.tree.find((n) => n.id === 'p4')!;
    expect(oldParentAfter.children.map((n) => `${n.index}:${n.id}`)).toEqual(['1:a1']);
    expect(targetParentAfter.children.map((n) => `${n.index}:${n.id}`)).toEqual([
      '1:b1',
      '4:a2',
      '5:b4',
      '6:a4',
    ]);
  });

  it('returns tree unchanged when targetSiblingId is missing or same-parent reorder is a no-op', () => {
    const ws = createDefaultWorkspace('L:\\Vault');
    ws.tree = addClassNode(ws.tree, null, {
      id: 'n1',
      index: 1,
      name: 'First',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });
    ws.tree = addClassNode(ws.tree, null, {
      id: 'n4',
      index: 4,
      name: 'Fourth',
      folderPattern: null,
      filePattern: null,
      seqPadding: 1,
    });

    const missingTarget = moveClassNode(ws.tree, 'n1', null, {
      placement: 'before',
      targetSiblingId: 'nonexistent',
    });
    expect(missingTarget).toBe(ws.tree);

    const noOpBefore = moveClassNode(ws.tree, 'n1', null, {
      placement: 'before',
      targetSiblingId: 'n4',
    });
    expect(noOpBefore).toBe(ws.tree);

    const noOpAfter = moveClassNode(ws.tree, 'n4', null, {
      placement: 'after',
      targetSiblingId: 'n1',
    });
    expect(noOpAfter).toBe(ws.tree);
  });
});
