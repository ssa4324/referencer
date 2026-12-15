import type { ClassNode, WorkspaceConfig } from './types';
import { formatFolderName, sanitizeWindowsName } from './pattern';
import {
  createDefaultSchemas,
  getSchemaForNodePath,
  renderFolderNameFromSchema,
} from './schema';

export function createDefaultWorkspace(rootPath: string): WorkspaceConfig {
  const schemas = createDefaultSchemas();
  return {
    version: 1,
    rootPath,
    defaultFolderPattern: '{code} {name}',
    defaultFilePattern: '{code}.{seq}_{orig}{ext}',
    codeSeparator: '.',
    schemas,
    defaultSchemaId: schemas[0].id,
    tree: [],
  };
}

export function findNodePath(tree: ClassNode[], nodeId: string): ClassNode[] | null {
  for (const node of tree) {
    if (node.id === nodeId) {
      return [node];
    }
    const childPath = findNodePath(node.children, nodeId);
    if (childPath) {
      return [node, ...childPath];
    }
  }
  return null;
}

export function findNode(tree: ClassNode[], nodeId: string): ClassNode | null {
  const path = findNodePath(tree, nodeId);
  return path ? path[path.length - 1] : null;
}

export function computeNodeCode(
  tree: ClassNode[],
  nodeId: string,
  separator = '.'
): string {
  const path = findNodePath(tree, nodeId);
  if (!path) return '';
  return path.map((n) => String(n.index)).join(separator);
}

export function resolveEffectivePatterns(
  workspace: WorkspaceConfig,
  nodeId: string
): { folderPattern: string; filePattern: string; seqPadding: number } {
  const path = findNodePath(workspace.tree, nodeId);
  let folderPattern = workspace.defaultFolderPattern;
  let filePattern = workspace.defaultFilePattern;
  let seqPadding = 1;

  if (!path) {
    return { folderPattern, filePattern, seqPadding };
  }

  for (const node of path) {
    if (node.folderPattern !== null && node.folderPattern.trim() !== '') {
      folderPattern = node.folderPattern;
    }
    if (node.filePattern !== null && node.filePattern.trim() !== '') {
      filePattern = node.filePattern;
    }
    seqPadding = node.seqPadding;
  }

  return { folderPattern, filePattern, seqPadding };
}

export function resolveNodeFolderSegments(
  workspace: WorkspaceConfig,
  nodeId: string,
  customFolderOverrides?: Record<string, string>
): string[] {
  const path = findNodePath(workspace.tree, nodeId);
  if (!path) return [];

  let activeFolderPattern = workspace.defaultFolderPattern;
  const segments: string[] = [];
  const codes: string[] = [];

  for (let i = 0; i < path.length; i++) {
    const node = path[i];
    codes.push(String(node.index));
    const subPath = path.slice(0, i + 1);
    const schema = getSchemaForNodePath(workspace, subPath);
    let segName: string;

    if (node.folderPattern !== null && node.folderPattern.trim() !== '') {
      activeFolderPattern = node.folderPattern;
      const code = codes.join(workspace.codeSeparator);
      segName = formatFolderName(activeFolderPattern, {
        code,
        index: node.index,
        name: node.name,
      });
    } else if (schema || (node.customFolderBlocks && node.customFolderBlocks.length > 0)) {
      segName = renderFolderNameFromSchema(
        schema ?? workspace.schemas[0],
        path,
        i,
        workspace.codeSeparator
      );
    } else {
      const code = codes.join(workspace.codeSeparator);
      segName = formatFolderName(activeFolderPattern, {
        code,
        index: node.index,
        name: node.name,
      });
    }

    const override = customFolderOverrides?.[node.id]?.trim();
    if (override) {
      segName = sanitizeWindowsName(override, segName);
    }
    segments.push(segName);
  }

  return segments;
}

export function getNextChildIndex(nodes: ClassNode[]): number {
  if (nodes.length === 0) return 1;
  return Math.max(...nodes.map((n) => n.index)) + 1;
}

export function sortTreeByIndex(nodes: ClassNode[]): ClassNode[] {
  return [...nodes]
    .sort((a, b) => a.index - b.index || a.name.localeCompare(b.name))
    .map((node) => ({
      ...node,
      children: sortTreeByIndex(node.children),
    }));
}

export function addClassNode(
  tree: ClassNode[],
  parentId: string | null,
  newNode: Omit<ClassNode, 'parentId' | 'children'>
): ClassNode[] {
  const nodeToInsert: ClassNode = {
    ...newNode,
    parentId,
    children: [],
  };

  if (parentId === null) {
    return sortTreeByIndex([...tree, nodeToInsert]);
  }

  const insertRec = (nodes: ClassNode[]): ClassNode[] =>
    nodes.map((node) => {
      if (node.id === parentId) {
        return {
          ...node,
          children: sortTreeByIndex([...node.children, nodeToInsert]),
        };
      }
      return {
        ...node,
        children: insertRec(node.children),
      };
    });

  return insertRec(tree);
}

export function updateClassNode(
  tree: ClassNode[],
  nodeId: string,
  patch: Partial<
    Pick<
      ClassNode,
      | 'name'
      | 'index'
      | 'schemaId'
      | 'customFolderBlocks'
      | 'customFileBlocks'
      | 'autoMatch'
      | 'fieldValues'
      | 'folderPattern'
      | 'filePattern'
      | 'seqPadding'
    >
  >
): ClassNode[] {
  const updateRec = (nodes: ClassNode[]): ClassNode[] =>
    nodes.map((node) => {
      if (node.id === nodeId) {
        return { ...node, ...patch };
      }
      return {
        ...node,
        children: updateRec(node.children),
      };
    });

  return sortTreeByIndex(updateRec(tree));
}

export function deleteClassNode(tree: ClassNode[], nodeId: string): ClassNode[] {
  const deleteRec = (nodes: ClassNode[]): ClassNode[] =>
    nodes
      .filter((node) => node.id !== nodeId)
      .map((node) => ({
        ...node,
        children: deleteRec(node.children),
      }));

  return deleteRec(tree);
}

function subtreeContains(node: ClassNode, targetId: string): boolean {
  if (node.id === targetId) return true;
  return node.children.some((child) => subtreeContains(child, targetId));
}

function assignSiblingSlots(nodes: ClassNode[], slots: number[]): ClassNode[] {
  return nodes.map((node, i) => ({
    ...node,
    index: slots[i] ?? i + 1,
  }));
}

export type TreeDropPosition =
  | { placement: 'inside' }
  | { placement: 'before' | 'after'; targetSiblingId: string };

/**
 * Moves a ClassNode to a new parent / sibling position using sparse-safe slot reassignment:
 * - Same-parent reorder preserves the sibling list's existing sorted slot numbers.
 * - Cross-parent move leaves old parent sibling indices untouched and allocates a new
 *   `max + 1` slot in the target parent without collapsing existing gaps.
 */
export function moveClassNode(
  tree: ClassNode[],
  sourceNodeId: string,
  targetParentId: string | null,
  position: TreeDropPosition = { placement: 'inside' },
  defaultSchemaId?: string
): ClassNode[] {
  const sourcePath = findNodePath(tree, sourceNodeId);
  if (!sourcePath || sourcePath.length === 0) return tree;
  const sourceNode = sourcePath[sourcePath.length - 1];
  const oldParentId =
    sourcePath.length >= 2 ? sourcePath[sourcePath.length - 2].id : null;

  if (targetParentId !== null && !findNode(tree, targetParentId)) {
    return tree;
  }
  if (targetParentId && subtreeContains(sourceNode, targetParentId)) {
    return tree;
  }
  if (
    position.placement !== 'inside' &&
    (position.targetSiblingId === sourceNodeId ||
      subtreeContains(sourceNode, position.targetSiblingId))
  ) {
    return tree;
  }

  const sameParent = oldParentId === targetParentId;
  const oldSiblings =
    oldParentId === null
      ? tree
      : findNode(tree, oldParentId)?.children ?? [];
  const targetSiblings = sameParent
    ? oldSiblings
    : targetParentId === null
      ? tree
      : findNode(tree, targetParentId)?.children ?? [];

  if (
    position.placement !== 'inside' &&
    !targetSiblings.some((s) => s.id === position.targetSiblingId)
  ) {
    return tree;
  }

  if (sameParent) {
    const curIdx = oldSiblings.findIndex((s) => s.id === sourceNodeId);
    if (curIdx !== -1) {
      if (position.placement === 'inside' && curIdx === oldSiblings.length - 1) {
        return tree;
      }
      if (position.placement === 'before') {
        const targetIdx = oldSiblings.findIndex((s) => s.id === position.targetSiblingId);
        if (targetIdx === curIdx + 1) return tree;
      } else if (position.placement === 'after') {
        const targetIdx = oldSiblings.findIndex((s) => s.id === position.targetSiblingId);
        if (targetIdx === curIdx - 1) return tree;
      }
    }
  }

  const sameParentSlots = sameParent
    ? oldSiblings.map((s) => s.index).sort((a, b) => a - b)
    : [];

  let extracted: ClassNode | null = null;
  const extractRec = (nodes: ClassNode[]): ClassNode[] => {
    const filtered: ClassNode[] = [];
    for (const node of nodes) {
      if (node.id === sourceNodeId) {
        extracted = node;
      } else {
        filtered.push({
          ...node,
          children: extractRec(node.children),
        });
      }
    }
    return filtered;
  };

  const treeWithoutSource = extractRec(tree);
  if (!extracted) return tree;

  const movedNode: ClassNode = {
    ...(extracted as ClassNode),
    parentId: targetParentId,
    schemaId:
      targetParentId === null
        ? (extracted as ClassNode).schemaId || defaultSchemaId
        : (extracted as ClassNode).schemaId,
  };

  const insertIntoList = (siblings: ClassNode[]): ClassNode[] => {
    if (sameParent) {
      const copy = [...siblings];
      if (position.placement === 'inside') {
        copy.push(movedNode);
      } else {
        const targetIdx = copy.findIndex((s) => s.id === position.targetSiblingId);
        if (targetIdx === -1) {
          copy.push(movedNode);
        } else {
          const insertAt = position.placement === 'before' ? targetIdx : targetIdx + 1;
          copy.splice(insertAt, 0, movedNode);
        }
      }
      return assignSiblingSlots(copy, sameParentSlots);
    }

    if (position.placement === 'inside') {
      const nextIndex = getNextChildIndex(siblings);
      return [...siblings, { ...movedNode, index: nextIndex }];
    }

    const nextSlot = getNextChildIndex(siblings);
    const targetSlots = [
      ...siblings.map((s) => s.index).sort((a, b) => a - b),
      nextSlot,
    ];
    const copy = [...siblings];
    const targetIdx = copy.findIndex((s) => s.id === position.targetSiblingId);
    if (targetIdx === -1) {
      copy.push(movedNode);
    } else {
      const insertAt = position.placement === 'before' ? targetIdx : targetIdx + 1;
      copy.splice(insertAt, 0, movedNode);
    }
    return assignSiblingSlots(copy, targetSlots);
  };

  if (targetParentId === null) {
    return insertIntoList(treeWithoutSource);
  }

  const insertRec = (nodes: ClassNode[]): ClassNode[] =>
    nodes.map((node) => {
      if (node.id === targetParentId) {
        return {
          ...node,
          children: insertIntoList(node.children),
        };
      }
      return {
        ...node,
        children: insertRec(node.children),
      };
    });

  return insertRec(treeWithoutSource);
}

export interface TreeFolderEntry {
  node: ClassNode;
  nodePath: ClassNode[];
  code: string;
  folderSegments: string[];
  relDir: string;
}

/**
 * Computes hierarchical codes, ancestor paths, and resolved folder segments for every
 * node in a single top-down O(N) pass, avoiding repeated ancestor re-rendering.
 */
export function buildTreeFolderIndex(
  workspace: WorkspaceConfig,
  customFolderOverrides?: Record<string, string>
): TreeFolderEntry[] {
  const result: TreeFolderEntry[] = [];

  const walk = (
    nodes: ClassNode[],
    ancestorPath: ClassNode[],
    codeParts: string[],
    parentSegments: string[],
    inheritedFolderPattern: string
  ) => {
    for (const node of nodes) {
      const nextPath = [...ancestorPath, node];
      const nextCodes = [...codeParts, String(node.index)];
      const code = nextCodes.join(workspace.codeSeparator);
      const depth = nextPath.length - 1;
      const schema = getSchemaForNodePath(workspace, nextPath);

      let activePattern = inheritedFolderPattern;
      let segName: string;

      if (node.folderPattern !== null && node.folderPattern.trim() !== '') {
        activePattern = node.folderPattern;
        segName = formatFolderName(activePattern, {
          code,
          index: node.index,
          name: node.name,
        });
      } else if (schema || (node.customFolderBlocks && node.customFolderBlocks.length > 0)) {
        segName = renderFolderNameFromSchema(
          schema ?? workspace.schemas[0],
          nextPath,
          depth,
          workspace.codeSeparator
        );
      } else {
        segName = formatFolderName(activePattern, {
          code,
          index: node.index,
          name: node.name,
        });
      }

      const override = customFolderOverrides?.[node.id]?.trim();
      if (override) {
        segName = sanitizeWindowsName(override, segName);
      }

      const folderSegments = [...parentSegments, segName];
      result.push({
        node,
        nodePath: nextPath,
        code,
        folderSegments,
        relDir: folderSegments.join('/'),
      });

      if (node.children.length > 0) {
        walk(node.children, nextPath, nextCodes, folderSegments, activePattern);
      }
    }
  };

  walk(workspace.tree, [], [], [], workspace.defaultFolderPattern);
  return result;
}

export function flattenTree(
  tree: ClassNode[],
  separator = '.'
): Array<{ node: ClassNode; code: string; depth: number }> {
  const result: Array<{ node: ClassNode; code: string; depth: number }> = [];

  const walk = (nodes: ClassNode[], prefix: string[], depth: number) => {
    for (const node of nodes) {
      const nextPrefix = [...prefix, String(node.index)];
      result.push({
        node,
        code: nextPrefix.join(separator),
        depth,
      });
      walk(node.children, nextPrefix, depth + 1);
    }
  };

  walk(tree, [], 0);
  return result;
}
