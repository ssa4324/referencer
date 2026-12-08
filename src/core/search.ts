import type { ClassNode, StagedFile } from './types';

export interface ClassSearchOption {
  nodeId: string;
  code: string;
  name: string;
  breadcrumb: string;
  searchText: string;
}

export function buildClassSearchOptions(
  tree: ClassNode[],
  separator = '.'
): ClassSearchOption[] {
  const options: ClassSearchOption[] = [];

  const walk = (
    nodes: ClassNode[],
    codeParts: string[],
    crumbParts: string[]
  ) => {
    for (const node of nodes) {
      const nextCodes = [...codeParts, String(node.index)];
      const code = nextCodes.join(separator);
      const nextCrumbs = [...crumbParts, `${code} ${node.name}`];
      const breadcrumb = nextCrumbs.join(' / ');

      options.push({
        nodeId: node.id,
        code,
        name: node.name,
        breadcrumb,
        searchText: `${code} ${node.name} ${breadcrumb}`.toLowerCase(),
      });

      walk(node.children, nextCodes, nextCrumbs);
    }
  };

  walk(tree, [], []);
  return options;
}

function tokenizeQuery(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(haystackLower: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  return tokens.every((token) => haystackLower.includes(token));
}

export function filterClassOptions(
  options: ClassSearchOption[],
  query: string
): ClassSearchOption[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return options;
  return options.filter((opt) => matchesTokens(opt.searchText, tokens));
}

/**
 * Returns the set of node IDs that either match the search query directly
 * (including ancestor context, e.g. "bank sbi") or are ancestors of a matching descendant.
 * Returns null when query is empty.
 */
export function getVisibleTreeNodeIds(
  tree: ClassNode[],
  query: string,
  separator = '.'
): Set<string> | null {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return null;
  const visibleIds = new Set<string>();

  const walk = (
    node: ClassNode,
    codeParts: string[],
    ancestorIds: string[],
    ancestorSearchParts: string[]
  ): boolean => {
    const nextCodes = [...codeParts, String(node.index)];
    const code = nextCodes.join(separator);
    const selfSegment = `${code} ${node.name}`.toLowerCase();
    const pathParts = [...ancestorSearchParts, selfSegment];
    const selfMatches = matchesTokens(pathParts.join(' '), tokens);

    let childMatches = false;
    for (const child of node.children) {
      if (walk(child, nextCodes, [...ancestorIds, node.id], pathParts)) {
        childMatches = true;
      }
    }

    if (selfMatches || childMatches) {
      visibleIds.add(node.id);
      for (const ancId of ancestorIds) {
        visibleIds.add(ancId);
      }
      return true;
    }

    return false;
  };

  for (const root of tree) {
    walk(root, [], [], []);
  }

  return visibleIds;
}

export function filterStagedFiles(
  files: StagedFile[],
  query: string,
  optionsById: Record<string, ClassSearchOption | undefined>
): StagedFile[] {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return files;

  return files.filter((file) => {
    const classOpt = optionsById[file.targetNodeId];
    const fieldVals = file.fieldValues ? Object.values(file.fieldValues).join(' ') : '';
    const haystack = [
      `${file.originalName}${file.ext}`,
      file.sourcePath,
      file.customTag ?? '',
      fieldVals,
      classOpt?.breadcrumb ?? '',
    ]
      .join(' ')
      .toLowerCase();

    return matchesTokens(haystack, tokens);
  });
}
