import { flattenTree } from './hierarchy';
import { sanitizeWindowsName } from './pattern';
import type {
  ClassAutoMatchRule,
  ClassNode,
  SmartNameConfig,
  StagedFile,
} from './types';

export const DEFAULT_SMART_NAME_CONFIG: Required<SmartNameConfig> = {
  includeParent: true,
  includeDetails: true,
  includePeriod: true,
  pruneUmbrellaWords: true,
  maxLength: 34,
  maxDetails: 4,
  excludeWords: [],
  separator: '-',
};

export function normalizeSmartNameConfig(
  cfg?: SmartNameConfig | null
): Required<SmartNameConfig> {
  const rawMaxLen = cfg?.maxLength;
  const maxLength =
    typeof rawMaxLen === 'number' && Number.isFinite(rawMaxLen) && rawMaxLen >= 0
      ? Math.round(rawMaxLen)
      : DEFAULT_SMART_NAME_CONFIG.maxLength;
  const rawMaxDet = cfg?.maxDetails;
  const maxDetails =
    typeof rawMaxDet === 'number' && Number.isFinite(rawMaxDet)
      ? Math.max(0, Math.min(4, Math.round(rawMaxDet)))
      : DEFAULT_SMART_NAME_CONFIG.maxDetails;
  const rawSep = cfg?.separator;
  const separator =
    rawSep === '-' || rawSep === '_' || rawSep === ' '
      ? rawSep
      : DEFAULT_SMART_NAME_CONFIG.separator;
  const excludeWords = Array.isArray(cfg?.excludeWords)
    ? cfg.excludeWords
        .map((w) => (typeof w === 'string' ? w.trim() : ''))
        .filter(Boolean)
    : [];
  return {
    includeParent: cfg?.includeParent ?? DEFAULT_SMART_NAME_CONFIG.includeParent,
    includeDetails: cfg?.includeDetails ?? DEFAULT_SMART_NAME_CONFIG.includeDetails,
    includePeriod: cfg?.includePeriod ?? DEFAULT_SMART_NAME_CONFIG.includePeriod,
    pruneUmbrellaWords:
      cfg?.pruneUmbrellaWords ?? DEFAULT_SMART_NAME_CONFIG.pruneUmbrellaWords,
    maxLength,
    maxDetails,
    excludeWords,
    separator,
  };
}

export type DeckRouteMatchKind = 'rule' | 'index' | 'name' | 'both';
export type DeckRouteConfidence = 'high' | 'medium' | 'low';

export interface DeckRouteCandidate {
  nodeId: string;
  nodeName: string;
  breadcrumb: string;
  code: string;
  matchedBy: string[];
  matchKind: DeckRouteMatchKind;
  confidence: DeckRouteConfidence;
  confidenceReason: string;
  isParentClass?: boolean;
  isFolderOnlyMatch?: boolean;
  matchedSourcePath?: string;
  /** Original filename stem remaining after stripping a matched leading class/seq index */
  cleanedOrig?: string;
  /** Clean filename stem (`{orig}`) synthesized from branch + file/folder context */
  suggestedOrig?: string;
  /** Human-readable explanation of how `suggestedOrig` was derived */
  suggestedNameReason?: string;
  score: number;
}

export interface DeckRouteOptions {
  rootPath?: string;
  baseFolderName?: string;
  smartNameConfig?: SmartNameConfig;
  /** Optional per-staged-file SmartNameConfig overrides keyed by `StagedFile.id` */
  smartNameConfigByFileId?: Record<string, SmartNameConfig>;
}

export interface DeckRouteSuggestion extends DeckRouteCandidate {
  detectedPrefix?: string;
  needsIndexFix?: boolean;
  parsedSeq?: number;
  alternates?: DeckRouteCandidate[];
  topOptions?: DeckRouteCandidate[];
}

export function parseKeywordsInput(raw: string): string[] {
  const seenLower = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seenLower.has(lower)) continue;
    seenLower.add(lower);
    out.push(clean);
  }
  return out;
}

export function parseExtensionsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,\n;]+/)) {
    const stripped = part.trim().replace(/^\*+/, '').toLowerCase();
    if (!stripped || stripped === '.') continue;
    const normalized = stripped.startsWith('.') ? stripped : `.${stripped}`;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileAutoKeywordMatcher(keyword: string): RegExp | null {
  const kwLower = keyword.trim().normalize('NFC').toLowerCase();
  if (!kwLower) return null;

  // Reject pure separator strings (e.g. "." or "---")
  if (/^[-_.\s]+$/.test(kwLower)) return null;

  const tokens = kwLower.match(/\p{L}+|\p{N}+|[^\p{L}\p{N}\-_.\s]+/gu);
  if (!tokens || tokens.length === 0) {
    return new RegExp(escapeRegExp(kwLower));
  }

  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  let prefix = '';
  if (kwLower.startsWith('.')) {
    prefix = '\\.';
  } else if (/^[-_\s]/.test(kwLower)) {
    prefix = '[-_\\s]';
  } else if (/^\p{N}/u.test(first)) {
    prefix = '(?<!\\p{N})';
  }

  let suffix = '';
  if (kwLower.endsWith('.')) {
    suffix = '\\.';
  } else if (/[-_\s]$/.test(kwLower)) {
    suffix = '[-_\\s]';
  } else if (/\p{N}$/u.test(last)) {
    suffix = '(?!\\p{N})';
  }

  let body = '';
  for (let i = 0; i < tokens.length; i++) {
    if (i > 0) {
      const bothDigits =
        /^\p{N}+$/u.test(tokens[i - 1]) && /^\p{N}+$/u.test(tokens[i]);
      body += bothDigits ? '[-_.\\s]+' : '[-_.\\s]*';
    }
    body += escapeRegExp(tokens[i]);
  }

  return new RegExp(`${prefix}${body}${suffix}`, 'u');
}

/**
 * Matches a keyword against a lowercased filename (`stem + ext`) while:
 * - Normalizing Unicode (NFC) and treating separators (`-`, `_`, `.`, space) and
 *   letter<->digit transitions flexibly (e.g., `gstr-1` <-> `GSTR1`).
 * - Requiring a separator between separate number groups (`1-2` does not match `12`).
 * - Enforcing digit boundaries (`gstr1` / `gstr-1` does not match `GSTR10`).
 */
export function matchesAutoKeyword(
  fullNameLower: string,
  keyword: string
): boolean {
  const matcher = compileAutoKeywordMatcher(keyword);
  if (!matcher) return false;
  return matcher.test(fullNameLower.normalize('NFC').toLowerCase());
}

export function normalizeAutoMatchRule(
  rule?: ClassAutoMatchRule | null
): ClassAutoMatchRule | null {
  if (!rule) return null;
  const keywords = parseKeywordsInput((rule.keywords ?? []).join(', '));
  const extensions = parseExtensionsInput((rule.extensions ?? []).join(', '));
  const excludeKeywords = parseKeywordsInput(
    (rule.excludeKeywords ?? []).join(', ')
  );
  if (keywords.length === 0 && extensions.length === 0 && excludeKeywords.length === 0) {
    return null;
  }
  return {
    keywords,
    matchMode: rule.matchMode === 'all' ? 'all' : 'any',
    extensions,
    ...(excludeKeywords.length > 0 ? { excludeKeywords } : {}),
  };
}

export function hasAutoMatchRule(rule?: ClassAutoMatchRule | null): boolean {
  return normalizeAutoMatchRule(rule) !== null;
}

export function formatAutoMatchSummary(rule?: ClassAutoMatchRule | null): string {
  const norm = normalizeAutoMatchRule(rule);
  if (!norm) return '';
  const parts: string[] = [];
  if (norm.keywords.length > 0) {
    const joiner = norm.matchMode === 'all' ? ' + ' : ', ';
    parts.push(norm.keywords.join(joiner));
  }
  if (norm.excludeKeywords && norm.excludeKeywords.length > 0) {
    parts.push(`!${norm.excludeKeywords.join(', ')}`);
  }
  if (norm.extensions.length > 0) {
    parts.push(`(${norm.extensions.join(', ')})`);
  }
  return parts.join(' ');
}

interface CompiledRuleEntry {
  nodeId: string;
  nodeName: string;
  breadcrumb: string;
  pathNames: string[];
  code: string;
  depth: number;
  isLeaf: boolean;
  rule: ClassAutoMatchRule;
  compiledKeywords: Array<{ raw: string; regex: RegExp | null }>;
  compiledExcludes: RegExp[];
}

interface TreeIndexEntry {
  nodeId: string;
  nodeName: string;
  breadcrumb: string;
  pathNames: string[];
  code: string;
  segmentsKey: string;
  depth: number;
  isLeaf: boolean;
}

interface TreeNameMatchEntry {
  nodeId: string;
  nodeName: string;
  breadcrumb: string;
  pathNames: string[];
  code: string;
  depth: number;
  isLeaf: boolean;
  selfTokens: string[];
  collapsedAlias: string | null;
  selfPhrase: string | null;
  ancestorGroups: string[][];
  descendantIds: Set<string>;
}

const NAME_MATCH_STOPWORDS = new Set([
  'and',
  'or',
  'of',
  'the',
  'for',
  'in',
  'to',
  'by',
  'on',
  'at',
  'with',
  'from',
  'misc',
]);

function normalizeNameToken(raw: string): string {
  const lower = raw.normalize('NFC').toLowerCase();
  if (lower.length >= 4) {
    if (lower.endsWith('ies')) {
      return `${lower.slice(0, -3)}y`;
    }
    if (/(?:ses|xes|zes|ches|shes)$/.test(lower)) {
      return lower.slice(0, -2);
    }
    if (
      lower.endsWith('s') &&
      !lower.endsWith('ss') &&
      !lower.endsWith('is') &&
      !lower.endsWith('us')
    ) {
      return lower.slice(0, -1);
    }
  }
  return lower;
}

function tokenizeForNameMatch(
  raw: string,
  includeCollapsedLetterDigit = false
): {
  ordered: string[];
  tokenSet: Set<string>;
  subTokenSet: Set<string>;
  collapsedAlias: string | null;
} {
  const normalized = raw.normalize('NFC');
  // Split camelCase boundaries (lowercase -> uppercase only, preserving 3B / 26Q)
  const camelSplit = normalized.replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2');
  const rawChunks = camelSplit.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

  const ordered: string[] = [];
  const tokenSet = new Set<string>();
  const subTokenSet = new Set<string>();

  for (const chunk of rawChunks) {
    if (chunk.length < 2 || /^\p{N}+$/u.test(chunk) || NAME_MATCH_STOPWORDS.has(chunk)) {
      continue;
    }
    const norm = normalizeNameToken(chunk);
    if (norm.length >= 2 && !NAME_MATCH_STOPWORDS.has(norm)) {
      ordered.push(norm);
      tokenSet.add(norm);
    }

    // Add letter-only sub-token when chunk mixes letters and digits (e.g. "gstr1" -> "gstr")
    const letterDigitParts = chunk.match(/\p{L}+|\p{N}+/gu);
    if (letterDigitParts && letterDigitParts.length > 1) {
      for (const part of letterDigitParts) {
        if (part.length >= 3 && !/^\p{N}+$/u.test(part)) {
          const normPart = normalizeNameToken(part);
          if (!NAME_MATCH_STOPWORDS.has(normPart)) {
            subTokenSet.add(normPart);
          }
        }
      }
    }
  }

  let collapsedAlias: string | null = null;
  // Collapse separator-joined identifiers like "GSTR-1" -> "gstr1", "Villa A" -> "villaa", "Phase 2" -> "phase2"
  if (includeCollapsedLetterDigit) {
    const lowerNorm = normalized.toLowerCase();
    const pairMatches = lowerNorm.matchAll(/(\p{L}{2,})[-_.]+(\p{N}+[\p{L}\p{N}]*)/gu);
    for (const pm of pairMatches) {
      const collapsed = normalizeNameToken(`${pm[1]}${pm[2]}`);
      if (collapsed.length >= 3) {
        if (!collapsedAlias) collapsedAlias = collapsed;
        if (!tokenSet.has(collapsed)) {
          ordered.push(collapsed);
          tokenSet.add(collapsed);
        }
      }
    }
    const qualMatches = lowerNorm.matchAll(
      /(\p{L}{2,})[-_.\s]+(\p{L}|\p{N}{1,2})(?![\p{L}\p{N}])/gu
    );
    for (const qm of qualMatches) {
      const head = qm[1];
      if (
        NAME_MATCH_STOPWORDS.has(head) ||
        MONTH_INDEX_BY_NAME[head] ||
        FORMAT_LEAF_WORDS.has(head)
      ) {
        continue;
      }
      const collapsed = `${head}${qm[2]}`;
      if (!tokenSet.has(collapsed)) {
        ordered.push(collapsed);
        tokenSet.add(collapsed);
      }
    }
  }

  return { ordered, tokenSet, subTokenSet, collapsedAlias };
}

function splitOsPathSegments(rawPath: string): { drive: string; dirs: string[] } {
  const parts = rawPath.split(/[/\\]+/).filter(Boolean);
  if (parts.length > 0 && /^[a-z]:$/i.test(parts[0])) {
    return { drive: parts[0].toLowerCase(), dirs: parts.slice(1) };
  }
  return { drive: '', dirs: parts };
}

function getSourceDirSegments(
  sourcePath?: string,
  routeOptions?: DeckRouteOptions
): string[] {
  if (!sourcePath) return [];
  const src = splitOsPathSegments(sourcePath);
  if (src.dirs.length < 2 && !src.drive) return [];
  let dirs = src.dirs.slice(0, -1);
  if (routeOptions?.rootPath) {
    const root = splitOsPathSegments(routeOptions.rootPath);
    const sameDrive =
      !root.drive || !src.drive || root.drive === src.drive;
    if (
      sameDrive &&
      (root.drive || root.dirs.length > 0) &&
      dirs.length >= root.dirs.length &&
      root.dirs.every((seg, i) => seg.toLowerCase() === dirs[i].toLowerCase())
    ) {
      dirs = dirs.slice(root.dirs.length);
      const baseClean = routeOptions.baseFolderName?.trim().toLowerCase();
      if (baseClean && dirs[0]?.toLowerCase() === baseClean) {
        dirs = dirs.slice(1);
      }
    }
  }
  return dirs;
}

interface NumericChainSegment {
  raw: string;
  num: number;
  endOffset: number;
  sepBefore: string;
}

function isDateLikeDigitToken(digitsStr: string): boolean {
  if (digitsStr.length === 4) {
    const year = Number.parseInt(digitsStr, 10);
    return year >= 1900 && year <= 2099;
  }
  if (digitsStr.length === 8) {
    const yyyy = Number.parseInt(digitsStr.slice(0, 4), 10);
    const mm = Number.parseInt(digitsStr.slice(4, 6), 10);
    const dd = Number.parseInt(digitsStr.slice(6, 8), 10);
    return (
      yyyy >= 1900 &&
      yyyy <= 2099 &&
      mm >= 1 &&
      mm <= 12 &&
      dd >= 1 &&
      dd <= 31
    );
  }
  return false;
}

function isLeadingCalendarDateChain(segments: NumericChainSegment[]): boolean {
  if (
    segments.length >= 2 &&
    isDateLikeDigitToken(segments[1].raw) &&
    segments[0].num <= 31
  ) {
    return true;
  }
  if (
    segments.length >= 3 &&
    isDateLikeDigitToken(segments[2].raw) &&
    segments[0].num <= 31 &&
    segments[1].num <= 31
  ) {
    return true;
  }
  return false;
}

function parseLeadingNumericChain(stem: string): NumericChainSegment[] | null {
  const firstMatch = /^(\d+)/.exec(stem);
  if (!firstMatch) return null;
  const firstRaw = firstMatch[1];
  if (isDateLikeDigitToken(firstRaw)) return null;

  const segments: NumericChainSegment[] = [
    {
      raw: firstRaw,
      num: Number.parseInt(firstRaw, 10),
      endOffset: firstRaw.length,
      sepBefore: '',
    },
  ];

  let pos = firstRaw.length;
  const nextRe = /^([.\-_])(\d+)/;
  while (pos < stem.length) {
    const m = nextRe.exec(stem.slice(pos));
    if (!m) break;
    pos += m[0].length;
    segments.push({
      raw: m[2],
      num: Number.parseInt(m[2], 10),
      endOffset: pos,
      sepBefore: m[1],
    });
  }

  if (isLeadingCalendarDateChain(segments)) {
    return null;
  }

  return segments;
}

export interface SmartNameTreeContext {
  subtypeLeafNames?: ReadonlySet<string>;
  learnedAcronyms?: ReadonlySet<string>;
}

interface TreeNodeMeta {
  breadcrumb: string;
  pathNames: string[];
  isLeaf: boolean;
  descendantIds: Set<string>;
}

function collectUppercaseAcronyms(
  rawText: string,
  targetSet: Set<string>
): void {
  if (!rawText) return;
  for (const tok of rawText.split(/[^A-Za-z0-9]+/)) {
    if (!tok || tok.length < 2 || tok.length > 8) continue;
    if (!/^[A-Z][A-Z0-9]*$/.test(tok)) continue;
    if (/^\d+$/.test(tok)) continue;
    const low = tok.toLowerCase();
    if (
      MONTH_INDEX_BY_NAME[low] ||
      FORMAT_LEAF_WORDS.has(low) ||
      NAME_MATCH_STOPWORDS.has(low)
    ) {
      continue;
    }
    targetSet.add(low);
  }
}

function buildTreeIndexLookup(
  tree: ClassNode[],
  separator = '.'
): {
  entriesBySegKey: Map<string, TreeIndexEntry>;
  metaByNodeId: Map<string, TreeNodeMeta>;
  nameEntries: TreeNameMatchEntry[];
  nameEntriesById: Map<string, TreeNameMatchEntry>;
  smartContext: SmartNameTreeContext;
  maxDepth: number;
} {
  const entriesBySegKey = new Map<string, TreeIndexEntry>();
  const metaByNodeId = new Map<string, TreeNodeMeta>();
  const nameEntries: TreeNameMatchEntry[] = [];
  const parentIdsByNormName = new Map<string, Set<string>>();
  const learnedAcronyms = new Set<string>();
  let maxDepth = 0;

  const walk = (
    nodes: ClassNode[],
    codeParts: string[],
    segParts: number[],
    crumbParts: string[],
    nameParts: string[],
    ancestorTokenGroups: string[][],
    depth: number,
    parentId: string | null
  ): string[] => {
    const subtreeIds: string[] = [];
    for (const node of nodes) {
      const nextCodeParts = [...codeParts, String(node.index)];
      const nextSegParts = [...segParts, node.index];
      const code = nextCodeParts.join(separator);
      const nextCrumbs = [...crumbParts, `${code} ${node.name}`];
      const nextNames = [...nameParts, node.name];
      const breadcrumb = nextCrumbs.join(' / ');
      const isLeaf = node.children.length === 0;
      const segKey = nextSegParts.join('.');

      collectUppercaseAcronyms(node.name, learnedAcronyms);
      if (node.autoMatch?.keywords) {
        for (const kw of node.autoMatch.keywords) {
          collectUppercaseAcronyms(kw, learnedAcronyms);
        }
      }
      if (parentId !== null) {
        const normNodeName = normalizedAlphaNum(node.name);
        if (normNodeName && !FORMAT_LEAF_WORDS.has(normNodeName)) {
          const subtypeKey = normalizeNameToken(normNodeName);
          const parents = parentIdsByNormName.get(subtypeKey) ?? new Set<string>();
          parents.add(parentId);
          parentIdsByNormName.set(subtypeKey, parents);
          if (normNodeName !== subtypeKey) {
            const rawParents = parentIdsByNormName.get(normNodeName) ?? new Set<string>();
            rawParents.add(parentId);
            parentIdsByNormName.set(normNodeName, rawParents);
          }
        }
      }

      metaByNodeId.set(node.id, {
        breadcrumb,
        pathNames: nextNames,
        isLeaf,
        descendantIds: new Set<string>(),
      });
      if (!entriesBySegKey.has(segKey)) {
        entriesBySegKey.set(segKey, {
          nodeId: node.id,
          nodeName: node.name,
          breadcrumb,
          pathNames: nextNames,
          code,
          segmentsKey: segKey,
          depth,
          isLeaf,
        });
      }
      if (nextSegParts.length > maxDepth) {
        maxDepth = nextSegParts.length;
      }

      const selfTokResult = tokenizeForNameMatch(node.name, true);
      const selfTokensSet = new Set(selfTokResult.ordered);
      const selfTokens = [...selfTokensSet];
      if (node.fieldValues) {
        for (const val of Object.values(node.fieldValues)) {
          if (typeof val !== 'string' || !val.trim()) continue;
          collectUppercaseAcronyms(val, learnedAcronyms);
          for (const ft of tokenizeForNameMatch(val, true).ordered) {
            if (!selfTokensSet.has(ft)) {
              selfTokensSet.add(ft);
              selfTokens.push(ft);
            }
          }
        }
      }
      const rawNameTokens = tokenizeForNameMatch(node.name, false).ordered;
      const selfPhrase =
        rawNameTokens.length >= 2 ? rawNameTokens.join(' ') : null;
      const nextAncestorGroups =
        selfTokens.length > 0
          ? [...ancestorTokenGroups, selfTokens]
          : ancestorTokenGroups;

      const childDescIds =
        node.children.length > 0
          ? walk(
              node.children,
              nextCodeParts,
              nextSegParts,
              nextCrumbs,
              nextNames,
              nextAncestorGroups,
              depth + 1,
              node.id
            )
          : [];
      const metaEntry = metaByNodeId.get(node.id);
      if (metaEntry) {
        metaEntry.descendantIds = new Set(childDescIds);
      }

      if (selfTokens.length > 0) {
        nameEntries.push({
          nodeId: node.id,
          nodeName: node.name,
          breadcrumb,
          pathNames: nextNames,
          code,
          depth,
          isLeaf,
          selfTokens,
          collapsedAlias: selfTokResult.collapsedAlias,
          selfPhrase,
          ancestorGroups: ancestorTokenGroups,
          descendantIds: new Set(childDescIds),
        });
      }

      subtreeIds.push(node.id, ...childDescIds);
    }
    return subtreeIds;
  };

  walk(tree, [], [], [], [], [], 0, null);
  const subtypeLeafNames = new Set<string>();
  for (const [normName, parentIds] of parentIdsByNormName.entries()) {
    if (parentIds.size >= 2) {
      subtypeLeafNames.add(normName);
      subtypeLeafNames.add(normalizeNameToken(normName));
    }
  }
  const nameEntriesById = new Map(nameEntries.map((e) => [e.nodeId, e]));
  return {
    entriesBySegKey,
    metaByNodeId,
    nameEntries,
    nameEntriesById,
    smartContext: { subtypeLeafNames, learnedAcronyms },
    maxDepth,
  };
}

function extractCleanedOrigAtOffset(stem: string, endOffset: number): string | null {
  const after = stem.slice(endOffset);
  if (after.length > 0 && !/^[._\-\s]/.test(after)) {
    return null;
  }
  return after.replace(/^[._\-\s]+/, '');
}

/**
 * If `originalName` begins with a leading numeric index matching `targetSegments`
 * (even with wrong/mixed separators or zero-padding, e.g. `4-1.3` or `4-1.3_budget`
 * for class `4.1`), strips that leading index + immediate delimiter and returns the
 * remaining clean stem (`""` for `4-1.3`, `"budget"` for `4-1.3_budget`).
 */
export function stripNodeIndexPrefixFromOrig(
  originalName: string,
  targetSegments: number[]
): string {
  if (targetSegments.length === 0) return originalName;
  const segments = parseLeadingNumericChain(originalName);
  if (!segments || segments.length < 2 || segments.length < targetSegments.length) {
    return originalName;
  }

  for (let i = 0; i < targetSegments.length; i++) {
    if (segments[i].num !== targetSegments[i]) {
      return originalName;
    }
  }

  const k = targetSegments.length;
  // Avoid treating a trailing 4/8-digit year/date token as a sequence number;
  // strip the exact class prefix (e.g., 1.1.1 in 1.1.1.2026_audit) while keeping 2026 in orig.
  const nextIsDateLike = k < segments.length && isDateLikeDigitToken(segments[k].raw);
  if (nextIsDateLike && k === 1 && segments[0].num <= 31) {
    return originalName;
  }

  // Prefer consuming `<classSegments><sep><seq>` when valid and not date-like
  if (k < segments.length && !nextIsDateLike) {
    const afterSeq = extractCleanedOrigAtOffset(
      originalName,
      segments[k].endOffset
    );
    if (afterSeq !== null) {
      return afterSeq;
    }
  }

  const afterClass = extractCleanedOrigAtOffset(
    originalName,
    segments[k - 1].endOffset
  );
  return afterClass !== null ? afterClass : originalName;
}

interface IndexRouteMatch {
  entry: TreeIndexEntry;
  detectedPrefix: string;
  needsIndexFix: boolean;
  cleanedOrig: string;
  parsedSeq?: number;
  score: number;
}

function matchLeadingIndexAgainstTree(
  originalName: string,
  entriesBySegKey: Map<string, TreeIndexEntry>,
  maxDepth: number,
  separator = '.'
): IndexRouteMatch | null {
  if (entriesBySegKey.size === 0 || maxDepth === 0) return null;
  const segments = parseLeadingNumericChain(originalName);
  if (!segments || segments.length < 2) return null;

  const maxPrefixLen = Math.min(segments.length, maxDepth);
  for (let k = maxPrefixLen; k >= 1; k--) {
    const segKey = segments
      .slice(0, k)
      .map((s) => String(s.num))
      .join('.');
    const entry = entriesBySegKey.get(segKey);
    if (!entry) continue;

    // Avoid treating calendar dates like 04-01-2026 or trailing year tokens (e.g. 1.1.1.2026)
    // as a class+seq pair; for k >= 2 or non-date codes, fall through to exact classCode match.
    const nextIsDateLike = k < segments.length && isDateLikeDigitToken(segments[k].raw);
    if (nextIsDateLike && k === 1 && segments[0].num <= 31) {
      continue;
    }

    // Try consuming `<classCode><sep><seq>` first (only when next segment is not a year/date)
    let seqHadCleanBoundary = false;
    if (k < segments.length && !nextIsDateLike) {
      const seqSeg = segments[k];
      const cleanedWithSeq = extractCleanedOrigAtOffset(
        originalName,
        seqSeg.endOffset
      );
      if (cleanedWithSeq !== null) {
        seqHadCleanBoundary = true;
        // If followed immediately by another non-date numeric sub-segment (e.g. "4-1.3" when 4.1 doesn't exist),
        // don't falsely treat "4-1" as class 4 + seq 1.
        const looksLikeDeeperIndex =
          k + 1 < segments.length &&
          (segments[k + 1].sepBefore === '.' || segments[k + 1].sepBefore === '-') &&
          !isDateLikeDigitToken(segments[k + 1].raw) &&
          originalName[seqSeg.endOffset] === segments[k + 1].sepBefore;

        if (!looksLikeDeeperIndex) {
          const detectedPrefix = originalName.slice(0, seqSeg.endOffset);
          const canonicalPrefix = `${entry.code}${separator}${seqSeg.num}`;
          const needsIndexFix = detectedPrefix !== canonicalPrefix;
          return {
            entry,
            detectedPrefix,
            needsIndexFix,
            cleanedOrig: cleanedWithSeq,
            parsedSeq: seqSeg.num,
            score: 300 + k * 50 + (entry.isLeaf ? 20 : 0),
          };
        }
      }
    }

    // Otherwise, consume exact `<classCode>` (e.g. "4-1_budget", "4-1_3rd_draft", or "1.1.1.2026_audit")
    if (k === segments.length || nextIsDateLike || !seqHadCleanBoundary) {
      const classEnd = segments[k - 1].endOffset;
      const cleanedClassOnly = extractCleanedOrigAtOffset(originalName, classEnd);
      if (cleanedClassOnly !== null) {
        const detectedPrefix = originalName.slice(0, classEnd);
        const needsIndexFix = detectedPrefix !== entry.code;
        return {
          entry,
          detectedPrefix,
          needsIndexFix,
          cleanedOrig: cleanedClassOnly,
          score: 280 + k * 50 + (entry.isLeaf ? 20 : 0),
        };
      }
    }
  }

  return null;
}

function compileTreeAutoRules(
  tree: ClassNode[],
  separator = '.',
  metaByNodeId?: Map<string, TreeNodeMeta>
): CompiledRuleEntry[] {
  const compiled: CompiledRuleEntry[] = [];
  for (const { node, code, depth } of flattenTree(tree, separator)) {
    const rule = normalizeAutoMatchRule(node.autoMatch);
    if (!rule) continue;
    const meta = metaByNodeId?.get(node.id);
    compiled.push({
      nodeId: node.id,
      nodeName: node.name,
      breadcrumb: meta?.breadcrumb ?? `${code} ${node.name}`,
      pathNames: meta?.pathNames ?? [node.name],
      code,
      depth,
      isLeaf: meta?.isLeaf ?? node.children.length === 0,
      rule,
      compiledKeywords: rule.keywords.map((raw) => ({
        raw,
        regex: compileAutoKeywordMatcher(raw),
      })),
      compiledExcludes: (rule.excludeKeywords ?? [])
        .map(compileAutoKeywordMatcher)
        .filter((r): r is RegExp => r !== null),
    });
  }
  return compiled;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_INDEX_BY_NAME: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const FORMAT_LEAF_WORDS = new Set([
  'json',
  'pdf',
  'csv',
  'tsv',
  'xlsx',
  'xls',
  'xlsm',
  'xlsb',
  'ods',
  'docx',
  'doc',
  'pptx',
  'ppt',
  'txt',
  'md',
  'xml',
  'zip',
  'rar',
  '7z',
  'tar',
  'gz',
  'img',
  'image',
  'images',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'heic',
  'bmp',
  'tif',
  'tiff',
  'ofx',
  'qfx',
  'file',
  'files',
  'docs',
  'document',
  'documents',
  'sheet',
  'sheets',
  'spreadsheet',
  'spreadsheets',
  'excel',
  'word',
  'powerpoint',
  'slides',
  'text',
  'data',
  'raw',
  'scan',
  'scans',
  'upload',
  'uploads',
  'download',
  'downloads',
  'export',
  'exports',
  'misc',
  'other',
  'others',
  'all',
  'general',
  'archive',
  'archives',
]);

const SUBTYPE_LEAF_WORDS = new Set([
  'statement',
  'statements',
  'invoice',
  'invoices',
  'return',
  'returns',
  'report',
  'reports',
  'summary',
  'ledger',
  'ledgers',
  'bill',
  'bills',
  'receipt',
  'receipts',
  'working',
  'workings',
  'draft',
  'drafts',
  'b2b',
  'b2c',
  'monthly',
  'quarterly',
  'annual',
  'amended',
  'revised',
  'nil',
  'computation',
  'computations',
  'challan',
  'challans',
  'certificate',
  'certificates',
  'reconciliation',
  'recon',
  'register',
  'registers',
  'balance',
  'balances',
  'voucher',
  'vouchers',
  'slip',
  'slips',
  'payslip',
  'payslips',
  'payroll',
  'salary',
  'journal',
  'journals',
  'schedule',
  'schedules',
  'annexure',
  'annexures',
  'extract',
  'extracts',
  'workpaper',
  'workpapers',
  'backup',
  'backups',
  'notice',
  'notices',
  'order',
  'orders',
  'intimation',
  'intimations',
  'confirmation',
  'confirmations',
  'acknowledgement',
  'acknowledgements',
  'acknowledgment',
  'acknowledgments',
  'ack',
  'filing',
  'filings',
  'assessment',
  'assessments',
  'appeal',
  'appeals',
  'brs',
  'cdnr',
  'cdnur',
  'hsn',
  'itc',
  'ais',
  'tis',
  '26as',
  'kyc',
]);

const ALLOCATION_NOISE_WORDS = new Set([
  ...NAME_MATCH_STOPWORDS,
  'as',
  'dtd',
  'dated',
  'wef',
  'upto',
  'till',
  'ended',
  'ending',
  'period',
  'thru',
  'through',
  'via',
  'fw',
  'fwd',
  'whatsapp',
  'screenshot',
  'screenshots',
  'camscanner',
  'download',
  'downloaded',
  'downloads',
  'export',
  'exported',
  'exports',
  'portal',
  'copy',
  'final',
  'latest',
  'new',
  'old',
  'temp',
  'tmp',
  'untitled',
  'scan',
  'scanned',
  'img',
  'doc',
  'docs',
  'document',
  'documents',
  'file',
  'files',
  'data',
  'output',
  'view',
  'print',
  'attachment',
  'attached',
  'page',
  'pages',
  'part',
  'record',
  'records',
  'upload',
  'uploaded',
  'generated',
  'saved',
  'converted',
  'merged',
  'compressed',
  'return',
  'returns',
]);

const MONTH_ALT =
  'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';

function formatShortMonthYear(month1Based: number, yearStr: string): string {
  const shortMon = SHORT_MONTHS[month1Based - 1] ?? 'Jan';
  const cleanYear = yearStr.length === 4 ? yearStr.slice(2) : yearStr;
  return `${shortMon}${cleanYear}`;
}

interface ExtractedPeriod {
  token: string;
  spans: Array<[number, number]>;
}

function formatFyRangeToken(tag: string, rawY1: string, rawY2: string): string | null {
  const n1 = Number.parseInt(rawY1, 10);
  const n2 = Number.parseInt(rawY2, 10);
  if (Number.isNaN(n1) || Number.isNaN(n2)) return null;
  const fullY1 = rawY1.length === 4 ? n1 : 2000 + n1;
  const fullY2 =
    rawY2.length === 4
      ? n2
      : n2 === 0 && fullY1 % 100 === 99
        ? fullY1 + 1
        : Math.floor(fullY1 / 100) * 100 + n2;
  if (fullY2 !== fullY1 + 1) return null;
  const yy1 = String(fullY1).slice(2);
  const yy2 = String(fullY2).slice(2);
  return `${tag}${yy1}-${yy2}`;
}

function extractPeriodFromText(text: string): ExtractedPeriod | null {
  if (!text) return null;

  // 1. Month range + Year (e.g. "Apr-Jun 2026", "Jan_to_Mar26", "Apr26-Mar27")
  const rangeRe = new RegExp(
    `(?<![a-z])(${MONTH_ALT})(?:[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d))?(?:[-_.\\s]+to[-_.\\s]+|[-_.\\s/]+)(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?!\\d)`,
    'i'
  );
  const rangeM = rangeRe.exec(text);
  if (rangeM) {
    const m1 = MONTH_INDEX_BY_NAME[rangeM[1].toLowerCase()];
    const m2 = MONTH_INDEX_BY_NAME[rangeM[3].toLowerCase()];
    if (m1 && m2) {
      const yy2 = rangeM[4].length === 4 ? rangeM[4].slice(2) : rangeM[4];
      const yy1 = rangeM[2]
        ? rangeM[2].length === 4
          ? rangeM[2].slice(2)
          : rangeM[2]
        : null;
      const token =
        yy1 && yy1 !== yy2
          ? `${SHORT_MONTHS[m1 - 1]}${yy1}-${SHORT_MONTHS[m2 - 1]}${yy2}`
          : `${SHORT_MONTHS[m1 - 1]}-${SHORT_MONTHS[m2 - 1]}${yy2}`;
      return {
        token,
        spans: [[rangeM.index, rangeM.index + rangeM[0].length]],
      };
    }
  }

  // 2. DD + Mon + Year (e.g. "15-May-2026", "15th May 26", "15May26")
  const dmyNameRe = new RegExp(
    `(?<![a-z\\d])(\\d{1,2})(?:st|nd|rd|th)?[-_.\\s]*(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?!\\d)`,
    'i'
  );
  const dmyNameM = dmyNameRe.exec(text);
  if (dmyNameM) {
    const beforeDmy = text.slice(0, dmyNameM.index).match(/([a-z]+)[-_.\s]+$/i);
    const prevWordIsFormQualifier =
      beforeDmy !== null &&
      FORM_CLAUSE_QUALIFIERS.has(beforeDmy[1].toLowerCase());
    const day = Number.parseInt(dmyNameM[1], 10);
    const mon = MONTH_INDEX_BY_NAME[dmyNameM[2].toLowerCase()];
    if (!prevWordIsFormQualifier && mon && day >= 1 && day <= 31) {
      return {
        token: formatShortMonthYear(mon, dmyNameM[3]),
        spans: [[dmyNameM.index, dmyNameM.index + dmyNameM[0].length]],
      };
    }
  }

  // 2b. Mon + DD + Year (e.g. "May 18, 2026", "May-18th-2026")
  const mdyNameRe = new RegExp(
    `(?<![a-z])(${MONTH_ALT})[-_.\\s]+(\\d{1,2})(?:st|nd|rd|th)?[-_.,\\s']+(19\\d{2}|20\\d{2}|[1-3]\\d)(?!\\d)`,
    'i'
  );
  const mdyNameM = mdyNameRe.exec(text);
  if (mdyNameM) {
    const day = Number.parseInt(mdyNameM[2], 10);
    const mon = MONTH_INDEX_BY_NAME[mdyNameM[1].toLowerCase()];
    if (mon && day >= 1 && day <= 31) {
      return {
        token: formatShortMonthYear(mon, mdyNameM[3]),
        spans: [[mdyNameM.index, mdyNameM.index + mdyNameM[0].length]],
      };
    }
  }

  // 3. Mon + Year (e.g. "May26", "May-2026", "May_26", "May 2026", "May'26")
  const monYearRe = new RegExp(
    `(?<![a-z])(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?!\\d)`,
    'i'
  );
  const monYearM = monYearRe.exec(text);
  if (monYearM) {
    const mon = MONTH_INDEX_BY_NAME[monYearM[1].toLowerCase()];
    if (mon) {
      return {
        token: formatShortMonthYear(mon, monYearM[2]),
        spans: [[monYearM.index, monYearM.index + monYearM[0].length]],
      };
    }
  }

  // 4. Year + Mon (e.g. "2026-May", "2026_May")
  const yearMonRe = new RegExp(
    `(?<!\\d)(19\\d{2}|20\\d{2})[-_.\\s]*(${MONTH_ALT})(?![a-z])`,
    'i'
  );
  const yearMonM = yearMonRe.exec(text);
  if (yearMonM) {
    const mon = MONTH_INDEX_BY_NAME[yearMonM[2].toLowerCase()];
    if (mon) {
      return {
        token: formatShortMonthYear(mon, yearMonM[1]),
        spans: [[yearMonM.index, yearMonM.index + yearMonM[0].length]],
      };
    }
  }

  // 5. Quarter + optional FY/Year/Range (e.g. "Q4_FY26", "Q1-2026", "Q4_FY25-26", "Q4")
  const quarterRe =
    /(?<![a-z0-9])(Q[1-4])(?:[-_.\s]*(?:(?:F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?(?:(19\d{2}|20\d{2}|[1-3]\d)(?:[-_/](?:19|20)?(\d{2}))?)?)?(?![a-z0-9])/i;
  const qM = quarterRe.exec(text);
  if (qM) {
    const q = qM[1].toUpperCase();
    const yr1 = qM[2] ? (qM[2].length === 4 ? qM[2].slice(2) : qM[2]) : '';
    const yr2 = qM[3] ?? '';
    const yr = yr1 && yr2 ? `FY${yr1}-${yr2}` : yr1;
    return {
      token: yr ? `${q}-${yr}` : q,
      spans: [[qM.index, qM.index + qM[0].length]],
    };
  }

  // 5b. Half-Year + FY/Year (e.g. "H1_FY26", "H2-2026", "H1_FY25-26")
  const halfYearRe =
    /(?<![a-z0-9])(H[12])[-_.\s]*(?:(?:F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?(19\d{2}|20\d{2}|[1-3]\d)(?:[-_/](?:19|20)?(\d{2}))?(?![a-z0-9])/i;
  const hM = halfYearRe.exec(text);
  if (hM) {
    const h = hM[1].toUpperCase();
    const yr1 = hM[2].length === 4 ? hM[2].slice(2) : hM[2];
    const yr = hM[3] ? `FY${yr1}-${hM[3]}` : yr1;
    return {
      token: `${h}-${yr}`,
      spans: [[hM.index, hM.index + hM[0].length]],
    };
  }

  // 6. Numeric full dates: ISO, DMY, MDY, short DMY (`18-05-26`), YYYYMMDD, DDMMYYYY
  const ymdDashRe = /(?<!\d)(19\d{2}|20\d{2})[-_.](0?[1-9]|1[0-2])[-_.](0?[1-9]|[12]\d|3[01])(?!\d)/;
  const ymdDashM = ymdDashRe.exec(text);
  if (ymdDashM) {
    return {
      token: formatShortMonthYear(Number.parseInt(ymdDashM[2], 10), ymdDashM[1]),
      spans: [[ymdDashM.index, ymdDashM.index + ymdDashM[0].length]],
    };
  }

  const dmyDashRe = /(?<!\d)(0?[1-9]|[12]\d|3[01])[-_.](0?[1-9]|1[0-2])[-_.](19\d{2}|20\d{2})(?!\d)/;
  const dmyDashM = dmyDashRe.exec(text);
  if (dmyDashM) {
    return {
      token: formatShortMonthYear(Number.parseInt(dmyDashM[2], 10), dmyDashM[3]),
      spans: [[dmyDashM.index, dmyDashM.index + dmyDashM[0].length]],
    };
  }

  const mdyDashRe = /(?<!\d)(0?[1-9]|1[0-2])[-_.](1[3-9]|2\d|3[01])[-_.](19\d{2}|20\d{2})(?!\d)/;
  const mdyDashM = mdyDashRe.exec(text);
  if (mdyDashM) {
    return {
      token: formatShortMonthYear(Number.parseInt(mdyDashM[1], 10), mdyDashM[3]),
      spans: [[mdyDashM.index, mdyDashM.index + mdyDashM[0].length]],
    };
  }

  const dmyShortRe =
    /(?<!\d[-_.])(?<![a-z0-9.])(0?[1-9]|[12]\d|3[01])([-_.])(0?[1-9]|1[0-2])\2(1[5-9]|[23]\d)(?![.\da-z])/i;
  const dmyShortM = dmyShortRe.exec(text);
  if (dmyShortM) {
    return {
      token: formatShortMonthYear(Number.parseInt(dmyShortM[3], 10), dmyShortM[4]),
      spans: [[dmyShortM.index, dmyShortM.index + dmyShortM[0].length]],
    };
  }

  const mdyShortRe =
    /(?<!\d[-_.])(?<![a-z0-9.])(0?[1-9]|1[0-2])([-_.])(1[3-9]|2\d|3[01])\2(1[5-9]|[23]\d)(?![.\da-z])/i;
  const mdyShortM = mdyShortRe.exec(text);
  if (mdyShortM) {
    return {
      token: formatShortMonthYear(Number.parseInt(mdyShortM[1], 10), mdyShortM[4]),
      spans: [[mdyShortM.index, mdyShortM.index + mdyShortM[0].length]],
    };
  }

  const ymdCompactRe = /(?<!\d)(199\d|20[0-3]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/;
  const ymdCompactM = ymdCompactRe.exec(text);
  if (ymdCompactM) {
    return {
      token: formatShortMonthYear(
        Number.parseInt(ymdCompactM[2], 10),
        ymdCompactM[1]
      ),
      spans: [[ymdCompactM.index, ymdCompactM.index + ymdCompactM[0].length]],
    };
  }

  const dmyCompactRe = /(?<!\d)(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(199\d|20[0-3]\d)(?!\d)/;
  const dmyCompactM = dmyCompactRe.exec(text);
  if (dmyCompactM) {
    return {
      token: formatShortMonthYear(
        Number.parseInt(dmyCompactM[2], 10),
        dmyCompactM[3]
      ),
      spans: [[dmyCompactM.index, dmyCompactM.index + dmyCompactM[0].length]],
    };
  }

  // 7. Numeric Month+Year (e.g. "2026-05", "05-2026", "052026", "202605")
  const ymDashRe = /(?<!\d)(19\d{2}|20\d{2})[-_.](0[1-9]|1[0-2])(?!\d)/;
  const ymDashM = ymDashRe.exec(text);
  if (ymDashM) {
    return {
      token: formatShortMonthYear(Number.parseInt(ymDashM[2], 10), ymDashM[1]),
      spans: [[ymDashM.index, ymDashM.index + ymDashM[0].length]],
    };
  }

  const myDashRe = /(?<!\d)(0[1-9]|1[0-2])[-_.](19\d{2}|20\d{2})(?!\d)/;
  const myDashM = myDashRe.exec(text);
  if (myDashM) {
    return {
      token: formatShortMonthYear(Number.parseInt(myDashM[1], 10), myDashM[2]),
      spans: [[myDashM.index, myDashM.index + myDashM[0].length]],
    };
  }

  const myCompactRe = /(?<!\d)(0[1-9]|1[0-2])(199\d|20[0-3]\d)(?!\d)/;
  const myCompactM = myCompactRe.exec(text);
  if (myCompactM) {
    return {
      token: formatShortMonthYear(
        Number.parseInt(myCompactM[1], 10),
        myCompactM[2]
      ),
      spans: [[myCompactM.index, myCompactM.index + myCompactM[0].length]],
    };
  }

  const ymCompactRe = /(?<!\d)(199\d|20[0-3]\d)(0[1-9]|1[0-2])(?!\d)/;
  const ymCompactM = ymCompactRe.exec(text);
  if (ymCompactM) {
    return {
      token: formatShortMonthYear(
        Number.parseInt(ymCompactM[2], 10),
        ymCompactM[1]
      ),
      spans: [[ymCompactM.index, ymCompactM.index + ymCompactM[0].length]],
    };
  }

  // 8. Explicit Fiscal/Assessment Year (e.g. "FY25-26", "F.Y. 2025-26", "AY26-27", "FY26")
  const fyRangeRe =
    /(?<![a-z0-9])(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*(?:((?:19|20)?\d{2})[-_\s/]+((?:19|20)?\d{2})|(19\d{2}|20\d{2}|[1-3]\d))(?![a-z0-9])/i;
  const fyM = fyRangeRe.exec(text);
  if (fyM) {
    const tag = fyM[1].toUpperCase().replace(/[^A-Z]/g, '');
    if (fyM[2] && fyM[3]) {
      const rangeToken = formatFyRangeToken(tag, fyM[2], fyM[3]);
      if (rangeToken) {
        return {
          token: rangeToken,
          spans: [[fyM.index, fyM.index + fyM[0].length]],
        };
      }
      const yy1 = fyM[2].length === 4 ? fyM[2].slice(2) : fyM[2].padStart(2, '0');
      const yy2 = fyM[3].length === 4 ? fyM[3].slice(2) : fyM[3].padStart(2, '0');
      return {
        token: `${tag}${yy1}-${yy2}`,
        spans: [[fyM.index, fyM.index + fyM[0].length]],
      };
    }
    const singleRaw = fyM[4]!;
    return {
      token: `${tag}${singleRaw.length === 4 ? singleRaw.slice(2) : singleRaw}`,
      spans: [[fyM.index, fyM.index + fyM[0].length]],
    };
  }

  // 9. Bare consecutive fiscal-year range (e.g. "26-27", "2025-26", "2025-2026") -> `FY26-27`
  const bareFyRangeRe =
    /(?<!\d[-_.])(?<![a-z0-9.])((?:19|20)\d{2}|1[5-9]|[23]\d)[-_\s/]+((?:19|20)?\d{2})(?![.\da-z])/g;
  for (const m of text.matchAll(bareFyRangeRe)) {
    const rangeToken = formatFyRangeToken('FY', m[1], m[2]);
    if (rangeToken && m.index !== undefined) {
      return {
        token: rangeToken,
        spans: [[m.index, m.index + m[0].length]],
      };
    }
  }

  return null;
}

function extractStandaloneMonth(
  text: string
): { month: number; span: [number, number] } | null {
  const re = new RegExp(`(?<![a-z])(${MONTH_ALT})(?![a-z])`, 'i');
  const m = re.exec(text);
  if (!m) return null;
  const month = MONTH_INDEX_BY_NAME[m[1].toLowerCase()];
  if (!month) return null;
  let spanStart = m.index;
  const prefixSlice = text.slice(0, m.index);
  const dayPrefixM =
    /(?:^|(?<![a-z0-9]))(\d{1,2})(?:st|nd|rd|th)?[-_.\s]*$/i.exec(prefixSlice);
  if (dayPrefixM) {
    const day = Number.parseInt(dayPrefixM[1], 10);
    const beforeDay = prefixSlice
      .slice(0, dayPrefixM.index)
      .match(/([a-z]+)[-_.\s]+$/i);
    const prevIsForm =
      beforeDay !== null && FORM_CLAUSE_QUALIFIERS.has(beforeDay[1].toLowerCase());
    if (!prevIsForm && day >= 1 && day <= 31) {
      spanStart = dayPrefixM.index;
    }
  }
  return { month, span: [spanStart, m.index + m[0].length] };
}

function extractStandaloneYearMatch(
  text: string
): { year: string; span: [number, number] } | null {
  const m = /(?<![a-z0-9])(?:(?:FY|AY)[-_. \t]*)?(20[0-3]\d|199\d)(?![a-z0-9])/i.exec(
    text
  );
  if (m) {
    return { year: m[1], span: [m.index, m.index + m[0].length] };
  }
  const fyShort = /(?<![a-z0-9])(?:FY|AY)[-_. \t]*([1-3]\d)(?![a-z0-9])/i.exec(text);
  return fyShort
    ? { year: fyShort[1], span: [fyShort.index, fyShort.index + fyShort[0].length] }
    : null;
}

function extractStandaloneYear(text: string): string | null {
  return extractStandaloneYearMatch(text)?.year ?? null;
}

function extractPeriodFromWhereabouts(
  originalName: string,
  sourceDirs: string[]
): {
  period: string;
  fileSpans: Array<[number, number]>;
  source: 'filename' | 'folder';
} | null {
  const directFile = extractPeriodFromText(originalName);
  if (directFile) {
    return {
      period: directFile.token,
      fileSpans: directFile.spans,
      source: 'filename',
    };
  }

  // Month in filename + Year in folder path (e.g. `.../2026/GSTR1_May.json`)
  const fileMonth = extractStandaloneMonth(originalName);
  if (fileMonth) {
    for (let i = sourceDirs.length - 1; i >= 0; i--) {
      const dirYear = extractStandaloneYear(sourceDirs[i]);
      if (dirYear) {
        return {
          period: formatShortMonthYear(fileMonth.month, dirYear),
          fileSpans: [fileMonth.span],
          source: 'filename',
        };
      }
    }
  }

  // Period inside ancestor folders (deepest -> shallowest)
  for (let i = sourceDirs.length - 1; i >= 0; i--) {
    const dirPeriod = extractPeriodFromText(sourceDirs[i]);
    if (dirPeriod) {
      return {
        period: dirPeriod.token,
        fileSpans: [],
        source: 'folder',
      };
    }
  }

  // Month folder + Year ancestor folder (e.g. `.../2026/May/download.json`)
  for (let i = sourceDirs.length - 1; i >= 0; i--) {
    const dirMon = extractStandaloneMonth(sourceDirs[i]);
    if (!dirMon) continue;
    for (let j = sourceDirs.length - 1; j >= 0; j--) {
      if (j === i) continue;
      const dirYear = extractStandaloneYear(sourceDirs[j]);
      if (dirYear) {
        return {
          period: formatShortMonthYear(dirMon.month, dirYear),
          fileSpans: [],
          source: 'folder',
        };
      }
    }
    return {
      period: SHORT_MONTHS[dirMon.month - 1],
      fileSpans: [],
      source: 'folder',
    };
  }

  if (fileMonth) {
    return {
      period: SHORT_MONTHS[fileMonth.month - 1],
      fileSpans: [fileMonth.span],
      source: 'filename',
    };
  }

  const fileYear = extractStandaloneYearMatch(originalName);
  if (fileYear) {
    return {
      period: fileYear.year,
      fileSpans: [fileYear.span],
      source: 'filename',
    };
  }

  return null;
}

function normalizedAlphaNum(raw: string): string {
  return raw.normalize('NFC').toLowerCase().replace(/[^a-z0-9]+/gu, '');
}

function isSegmentSubsumed(parent: string, child: string): boolean {
  const p = normalizedAlphaNum(parent);
  const c = normalizedAlphaNum(child);
  if (!p || !c) return true;
  if (c.includes(p)) return true;
  const pToks = tokenizeForNameMatch(parent, true).ordered;
  const cToks = new Set(tokenizeForNameMatch(child, true).ordered);
  return pToks.length > 0 && pToks.every((t) => cToks.has(t));
}

const GENERIC_UMBRELLA_WORDS = new Set([
  'bank',
  'banking',
  'finance',
  'financial',
  'financials',
  'tax',
  'taxes',
  'taxation',
  'accounting',
  'account',
  'accounts',
  'billing',
  'legal',
  'compliance',
  'admin',
  'administration',
  'general',
  'misc',
  'miscellaneous',
  'personal',
  'business',
  'company',
  'corporate',
  'office',
  'enterprise',
  'operations',
  'ops',
]);

function isGenericUmbrellaTerm(raw: string): boolean {
  const tokens = tokenizeForNameMatch(raw, false).ordered;
  if (tokens.length === 0) return false;
  return tokens.every(
    (t) => GENERIC_UMBRELLA_WORDS.has(t) || GENERIC_UMBRELLA_WORDS.has(normalizeNameToken(t))
  );
}

interface BranchSubjectParts {
  parentPart: string | null;
  leafPart: string;
  isSubtypeLeaf: boolean;
}

function pickBranchSubjectParts(
  pathNames: string[],
  ext: string,
  dynamicSubtypeNames?: ReadonlySet<string>
): BranchSubjectParts {
  if (pathNames.length === 0) {
    return { parentPart: null, leafPart: '', isSubtypeLeaf: false };
  }
  const extClean = ext.replace(/^\./, '').toLowerCase();

  const meaningful = [...pathNames];
  while (meaningful.length > 1) {
    const last = meaningful[meaningful.length - 1];
    const lastLower = normalizedAlphaNum(last);
    const lastTokens = tokenizeForNameMatch(last, false).ordered;
    const isExtOrContainer =
      lastLower === extClean ||
      FORMAT_LEAF_WORDS.has(lastLower) ||
      (lastTokens.length > 0 &&
        lastTokens.every(
          (t) => t === extClean || FORMAT_LEAF_WORDS.has(t)
        ));
    if (isExtOrContainer) {
      meaningful.pop();
    } else {
      break;
    }
  }

  const leaf = (meaningful[meaningful.length - 1] ?? pathNames[pathNames.length - 1]).trim();
  const leafTokens = tokenizeForNameMatch(leaf, false).ordered;
  const leafNorm = normalizedAlphaNum(leaf);
  const isSubtypeLeaf =
    Boolean(dynamicSubtypeNames?.has(leafNorm)) ||
    SUBTYPE_LEAF_WORDS.has(leafNorm) ||
    (leafTokens.length > 0 && leafTokens.every((t) => SUBTYPE_LEAF_WORDS.has(t)));

  if (isSubtypeLeaf && meaningful.length >= 2) {
    const parent = meaningful[meaningful.length - 2].trim();
    const parentNorm = normalizedAlphaNum(parent);
    if (!FORMAT_LEAF_WORDS.has(parentNorm) && !isSegmentSubsumed(parent, leaf)) {
      return { parentPart: parent, leafPart: leaf, isSubtypeLeaf: true };
    }
  }

  return { parentPart: null, leafPart: leaf, isSubtypeLeaf };
}

function stripSpansFromText(
  text: string,
  spans: Array<[number, number]>
): string {
  if (spans.length === 0) return text;
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let out = '';
  let cur = 0;
  for (const [start, end] of sorted) {
    if (start > cur) out += text.slice(cur, start);
    cur = Math.max(cur, end);
  }
  if (cur < text.length) out += text.slice(cur);
  return out;
}

const COMMON_TERM_ALIASES: Record<string, string[]> = {
  stmt: ['statement', 'statements'],
  stmts: ['statement', 'statements'],
  inv: ['invoice', 'invoices'],
  invs: ['invoice', 'invoices'],
  rcpt: ['receipt', 'receipts'],
  vch: ['voucher', 'vouchers'],
  cert: ['certificate', 'certificates'],
  certs: ['certificate', 'certificates'],
  recon: ['reconciliation'],
  reco: ['reconciliation'],
  reconcil: ['reconciliation'],
  agmt: ['agreement', 'agreements'],
  comp: ['computation', 'computations'],
  calc: ['computation', 'calculation'],
  chln: ['challan', 'challans'],
  sal: ['salary', 'payroll'],
  bal: ['balance', 'balances'],
  doc: ['document', 'documents'],
  docs: ['document', 'documents'],
  rep: ['report', 'reports'],
  rpt: ['report', 'reports'],
  reg: ['register', 'registers'],
  annex: ['annexure', 'annexures'],
  sch: ['schedule', 'schedules'],
  sec: ['section'],
  misc: ['miscellaneous'],
  fin: ['finance', 'financial', 'financials'],
  acct: ['account', 'accounts', 'accounting'],
  accts: ['account', 'accounts', 'accounting'],
  dept: ['department'],
};

const CANONICAL_UPPER_ACRONYMS = new Set([
  'gst',
  'gstr',
  'pan',
  'tan',
  'tds',
  'tcs',
  'itr',
  'ais',
  'tis',
  'hsn',
  'sac',
  'itc',
  'arn',
  'din',
  'cin',
  'llp',
  'epf',
  'esic',
  'esi',
  'roc',
  'mca',
  'sebi',
  'rbi',
  'msme',
  'neft',
  'rtgs',
  'imps',
  'upi',
  'emi',
  'grn',
  'boq',
  'bom',
  'loi',
  'mou',
  'nda',
  'sla',
  'kyc',
  'brs',
  'pnl',
  'cdnr',
  'cdnur',
  'b2cl',
  'b2cs',
  'rcm',
  'lut',
  'sez',
  'iec',
  'fema',
  'nri',
  'huf',
  'hr',
  'it',
  'id',
  'ca',
  'cs',
  'cfo',
  'ceo',
  'po',
  'so',
  'od',
  'cc',
  'pf',
  'fd',
  'rd',
  'hdfc',
  'icici',
  'sbi',
  'idfc',
  'hsbc',
  'rbl',
  'pnb',
]);

const NON_ACRONYM_CONSONANT_WORDS = new Set([
  'pvt',
  'ltd',
  'mrs',
  'pcs',
  'qty',
  'stmt',
  'stmts',
  'rcpt',
  'vch',
  'bldg',
  'mgmt',
  'ctrl',
  'chln',
  'drft',
  'drwg',
  'prsc',
  'cntr',
  'cnfr',
  'trfr',
  'mr',
  'ms',
  'dr',
]);

function isConsonantSkeletonOf(abbr: string, target: string): boolean {
  if (abbr.length < 4 || target.length < abbr.length + 2) return false;
  if (abbr[0] !== target[0]) return false;
  // Require consonant-heavy skeleton (no vowel runs like `oo` or `ea`)
  if (/[aeiou]{2,}/.test(abbr.slice(1))) return false;
  let j = 1;
  for (let i = 1; i < target.length && j < abbr.length; i++) {
    if (target[i] === abbr[j]) j += 1;
  }
  return j === abbr.length;
}

function isAbbrevForTargetWord(
  fTokLow: string,
  targetWord: string,
  learnedAcronyms?: ReadonlySet<string>,
  rawOrigSeg?: string
): boolean {
  if (!/^[a-z]{3,}$/.test(fTokLow)) return false;
  if (
    CANONICAL_UPPER_ACRONYMS.has(fTokLow) ||
    learnedAcronyms?.has(fTokLow) ||
    (rawOrigSeg !== undefined && /^[A-Z]{2,}$/.test(rawOrigSeg))
  ) {
    return false;
  }
  const aliases = COMMON_TERM_ALIASES[fTokLow];
  if (
    aliases !== undefined &&
    aliases.some(
      (exp) => exp === targetWord || normalizeNameToken(exp) === targetWord
    )
  ) {
    return true;
  }
  return (
    fTokLow.length >= 4 &&
    targetWord.length >= fTokLow.length + 2 &&
    (targetWord.startsWith(fTokLow) || isConsonantSkeletonOf(fTokLow, targetWord))
  );
}

function isTokenCoveredByBranch(
  rawSeg: string,
  low: string,
  normTok: string,
  compact: string,
  branchTokenSet: ReadonlySet<string>,
  branchCompactSet: ReadonlySet<string>,
  subjectNorm: string,
  learnedAcronyms?: ReadonlySet<string>
): boolean {
  if (
    branchTokenSet.has(normTok) ||
    branchTokenSet.has(low) ||
    branchCompactSet.has(compact) ||
    subjectNorm.includes(compact)
  ) {
    return true;
  }

  for (const bTok of branchTokenSet) {
    if (isAbbrevForTargetWord(low, bTok, learnedAcronyms, rawSeg)) {
      return true;
    }
  }
  return false;
}

function formatDescriptorToken(
  raw: string,
  learnedAcronyms?: ReadonlySet<string>
): string {
  const clean = raw.trim();
  if (!clean) return '';
  // Preserve PANs (`AABCU9603R`), canonical acronyms, and tree-learned uppercase acronyms (`MSA`, `POSH`, `BL`)
  if (/^[a-z]{5}\d{4}[a-z]$/i.test(clean)) {
    return clean.toUpperCase();
  }
  const cleanLow = clean.toLowerCase();
  if (CANONICAL_UPPER_ACRONYMS.has(cleanLow) || learnedAcronyms?.has(cleanLow)) {
    return clean.toUpperCase();
  }
  // Treat 3-5 letter consonant-only lowercase tokens (not contractions/honorifics) as initialisms (e.g. HDFC, CRM, SQL)
  if (
    /^[a-z]{3,5}$/.test(clean) &&
    !/[aeiouy]/.test(clean) &&
    !NON_ACRONYM_CONSONANT_WORDS.has(cleanLow)
  ) {
    return clean.toUpperCase();
  }
  // Preserve uppercase acronyms or mixed alpha-digit codes (e.g. B2B, GSTR)
  if (/^[A-Z0-9-]+$/.test(clean) && clean.length <= 6) {
    return clean;
  }
  if (
    /^[a-z0-9-]+$/.test(clean) &&
    /[a-z]/.test(clean) &&
    /\d/.test(clean) &&
    clean.length <= 6 &&
    !/^\d+(?:st|nd|rd|th)$/.test(clean)
  ) {
    return clean.toUpperCase();
  }
  if (/^[a-z]/.test(clean) && !/[A-Z]/.test(clean)) {
    return clean[0].toUpperCase() + clean.slice(1);
  }
  return clean;
}

const FORM_CLAUSE_QUALIFIERS = new Set([
  'form',
  'rule',
  'clause',
  'sec',
  'section',
  'sch',
  'schedule',
  'annex',
  'annexure',
  'chapter',
  'chap',
  'itr',
]);

const NUMERIC_QUALIFIER_PREFIX_WORDS = new Set([
  ...FORM_CLAUSE_QUALIFIERS,
  'invoice',
  'inv',
  'bill',
  'challan',
  'voucher',
  'vch',
  'receipt',
  'rcpt',
  'po',
  'so',
  'no',
  'ref',
  'sr',
  'part',
  'phase',
]);

const SECTION_ALPHA_QUALIFIERS = new Set([
  'part',
  'annex',
  'annexure',
  'schedule',
  'sch',
  'clause',
  'sec',
  'section',
  'form',
  'phase',
]);

const PART_SUFFIX_RE = /^(?:[a-z]|\d{1,2}|i{1,3}|iv|v|vi{0,3}|ix|x)$/i;

/**
 * Strips any leading numeric index prefix (e.g. `2.12_`, `4-1.3_`, `12_`) that is
 * not a calendar date so unindexed or mismatched class numbers never leak into `[orig]`.
 */
function stripLeadingNumericIndexForStem(stem: string): string {
  const trimmed = stem.replace(/^[._\-\s]+/, '');
  if (!trimmed) return '';
  const segments = parseLeadingNumericChain(trimmed);
  if (!segments || segments.length === 0) return trimmed;
  const lastSeg = segments[segments.length - 1];
  const cleaned = extractCleanedOrigAtOffset(trimmed, lastSeg.endOffset);
  return cleaned !== null ? cleaned : trimmed;
}

export interface SuggestedFileNameInfo {
  suggestedOrig: string;
  reason: string;
}

/**
 * Synthesizes a clean allocated filename stem (replacing `{orig}`) by combining
 * the suggested class branch, original filename context, and source folder path.
 */
export function buildSuggestedFileStem(params: {
  originalName: string;
  ext: string;
  pathNames: string[];
  nodeName: string;
  confidence: DeckRouteConfidence;
  matchedBy?: string[];
  sourceDirs?: string[];
  smartContext?: SmartNameTreeContext;
  smartNameConfig?: SmartNameConfig;
}): SuggestedFileNameInfo | null {
  const {
    originalName,
    ext,
    pathNames,
    nodeName,
    matchedBy = [],
    sourceDirs = [],
    smartContext,
    smartNameConfig,
  } = params;
  const cfg = normalizeSmartNameConfig(smartNameConfig);
  const effectivePath = pathNames.length > 0 ? pathNames : [nodeName];
  const subjectParts = pickBranchSubjectParts(
    effectivePath,
    ext,
    smartContext?.subtypeLeafNames
  );
  const fullSubjectLabel = subjectParts.parentPart
    ? `${subjectParts.parentPart}-${subjectParts.leafPart}`
    : subjectParts.leafPart;
  if (!fullSubjectLabel) return null;

  const userExcludeTokens = new Set<string>();
  const userExcludeCompacts = new Set<string>();
  for (const w of cfg.excludeWords) {
    const compact = normalizedAlphaNum(w);
    if (compact) userExcludeCompacts.add(compact);
    for (const t of tokenizeForNameMatch(w, true).ordered) {
      userExcludeTokens.add(t);
      userExcludeTokens.add(normalizeNameToken(t));
    }
  }
  const matchesUserExclude = (raw: string): boolean => {
    if (userExcludeTokens.size === 0 && userExcludeCompacts.size === 0) return false;
    const compact = normalizedAlphaNum(raw);
    if (compact && userExcludeCompacts.has(compact)) return true;
    const toks = tokenizeForNameMatch(raw, true).ordered;
    return (
      toks.length > 0 &&
      toks.some(
        (t) =>
          userExcludeTokens.has(t) || userExcludeTokens.has(normalizeNameToken(t))
      )
    );
  };
  const filterSegmentWords = (raw: string): string => {
    if (userExcludeTokens.size === 0 && userExcludeCompacts.size === 0) return raw;
    const compactWhole = normalizedAlphaNum(raw);
    if (compactWhole && userExcludeCompacts.has(compactWhole)) return '';
    const words = raw.split(/(\s+|-+|_+)/);
    const kept = words.filter(
      (part) => !part.trim() || /^[\s\-_]+$/.test(part) || !matchesUserExclude(part)
    );
    return kept.join('').replace(/^[\s\-_]+|[\s\-_]+$/g, '');
  };

  const periodInfo = cfg.includePeriod
    ? extractPeriodFromWhereabouts(originalName, sourceDirs)
    : null;
  const rawPeriodForStripping =
    periodInfo ?? extractPeriodFromWhereabouts(originalName, sourceDirs);

  // Build exclusion sets of tokens already covered by the class branch, extension, or noise
  const branchTokenSet = new Set<string>();
  const branchCompactSet = new Set<string>();
  for (const seg of effectivePath) {
    const compact = normalizedAlphaNum(seg);
    if (compact) branchCompactSet.add(compact);
    const toks = tokenizeForNameMatch(seg, true);
    for (const t of toks.ordered) branchTokenSet.add(t);
    for (const st of toks.subTokenSet) branchTokenSet.add(st);
  }
  const extClean = ext.replace(/^\./, '').toLowerCase();
  const isGstContext =
    branchTokenSet.has('gst') ||
    branchTokenSet.has('gstr') ||
    Array.from(branchCompactSet).some((k) => k.startsWith('gstr')) ||
    matchedBy.some((m) => /\bgstr?\d*/i.test(m));

  const withoutDates = rawPeriodForStripping
    ? stripSpansFromText(originalName, rawPeriodForStripping.fileSpans)
    : originalName;
  const withoutLeadingIndex = stripLeadingNumericIndexForStem(withoutDates);
  const withoutMachineNoise = withoutLeadingIndex
    .replace(
      /(?<![a-z0-9])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![a-z0-9])/gi,
      ' '
    )
    .replace(/(?<![a-z0-9])t\d{2}[-_:.]?\d{2}[-_:.]?\d{2}z?(?![a-z0-9])/gi, ' ')
    .replace(
      /(?<![a-z0-9])(?:whatsapp|camscanner|adobe\s*scan|microsoft\s*lens|office\s*lens|genius\s*scan|ilovepdf|smallpdf)(?![a-z0-9])/gi,
      ' '
    );
  const rawSegments = withoutMachineNoise
    .replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);

  const candidateDescriptors: Array<{ text: string; isUmbrella: boolean }> = [];
  const seenExtras = new Set<string>();
  const subjectNorm = normalizedAlphaNum(fullSubjectLabel);

  if (cfg.includeDetails && cfg.maxDetails > 0) {
    for (let i = 0; i < rawSegments.length; i++) {
      const seg = rawSegments[i];
      const low = seg.toLowerCase();
      const normTok = normalizeNameToken(low);
      const compact = normalizedAlphaNum(seg);
      const prevRaw = i > 0 ? rawSegments[i - 1] : '';
      const prevRawLow = prevRaw.toLowerCase();
      const prevNorm = normalizeNameToken(prevRawLow);
      const prevIsAlphaWord = /^[a-z]{2,}$/i.test(prevRaw);
      const prevIsDisallowedPrefix =
        FORMAT_LEAF_WORDS.has(prevRawLow) ||
        ALLOCATION_NOISE_WORDS.has(prevRawLow) ||
        ALLOCATION_NOISE_WORDS.has(prevNorm) ||
        Boolean(MONTH_INDEX_BY_NAME[prevRawLow]) ||
        matchesUserExclude(prevRaw);
      const prevIsKnownQualifierOrSubtype =
        NUMERIC_QUALIFIER_PREFIX_WORDS.has(prevRawLow) ||
        SUBTYPE_LEAF_WORDS.has(prevRawLow) ||
        SUBTYPE_LEAF_WORDS.has(prevNorm) ||
        Boolean(smartContext?.subtypeLeafNames?.has(normalizedAlphaNum(prevRawLow)));
      const prevWasPushed =
        candidateDescriptors.length > 0 &&
        candidateDescriptors[candidateDescriptors.length - 1].text.toLowerCase() ===
          prevRawLow;
      const isPairedRefNumber =
        prevIsAlphaWord &&
        !prevIsDisallowedPrefix &&
        /^\d{1,9}$/.test(seg) &&
        !isDateLikeDigitToken(seg) &&
        (prevIsKnownQualifierOrSubtype || (prevWasPushed && !/^0\d$/.test(seg)));
      const isPairedSectionAlpha =
        /^(?:[a-z]|i{1,3}|iv|v|vi{0,3}|ix|x)$/i.test(seg) &&
        SECTION_ALPHA_QUALIFIERS.has(prevRawLow);
      const isPairedSuffix = isPairedRefNumber || isPairedSectionAlpha;
      const isPairedPartWord =
        low === 'part' &&
        i + 1 < rawSegments.length &&
        PART_SUFFIX_RE.test(rawSegments[i + 1]);

      if (seg.length < 2 && !isPairedSuffix) continue;
      if (
        (/^\d+$/.test(seg) && !isPairedRefNumber) ||
        /^(?:v|ver|rev)\d+$/i.test(seg) ||
        (/^[0-9a-f]{8,}$/i.test(seg) && !isPairedRefNumber) ||
        /^t\d{6}z?$/i.test(seg)
      ) {
        continue;
      }
      const isPanToken = /^[a-z]{5}\d{4}[a-z]$/i.test(seg);
      if (/^\d{2}[a-z]{5}\d{4}[a-z][1-9a-z]z[0-9a-z]$/i.test(seg)) {
        continue;
      }
      if (!isPanToken && /^(?=.*[a-z])(?=(?:.*\d){4,})[a-z0-9]{10,}$/i.test(seg)) {
        continue;
      }
      if (isGstContext && /^r[1234]b?$/i.test(seg)) {
        continue;
      }
      if (
        low === extClean ||
        FORMAT_LEAF_WORDS.has(low) ||
        (!isPairedPartWord &&
          (ALLOCATION_NOISE_WORDS.has(low) || ALLOCATION_NOISE_WORDS.has(normTok))) ||
        matchesUserExclude(seg)
      ) {
        continue;
      }
      if (
        isTokenCoveredByBranch(
          seg,
          low,
          normTok,
          compact,
          branchTokenSet,
          branchCompactSet,
          subjectNorm,
          smartContext?.learnedAcronyms
        )
      ) {
        continue;
      }
      const formatted = isPairedSectionAlpha
        ? seg.toUpperCase()
        : formatDescriptorToken(seg, smartContext?.learnedAcronyms);
      if (
        isPairedSuffix &&
        candidateDescriptors.length > 0 &&
        candidateDescriptors[candidateDescriptors.length - 1].text.toLowerCase() ===
          prevRawLow
      ) {
        const lastIdx = candidateDescriptors.length - 1;
        candidateDescriptors[lastIdx] = {
          text: `${candidateDescriptors[lastIdx].text}-${formatted}`,
          isUmbrella: false,
        };
        continue;
      }
      if (seenExtras.has(normTok)) continue;
      seenExtras.add(normTok);
      candidateDescriptors.push({
        text: formatted,
        isUmbrella:
          GENERIC_UMBRELLA_WORDS.has(low) || GENERIC_UMBRELLA_WORDS.has(normTok),
      });
    }
  }

  let activeParent: string | null = cfg.includeParent
    ? subjectParts.parentPart
    : null;
  let activeLeaf: string | null = subjectParts.leafPart;

  if (activeParent) {
    const filteredParent = filterSegmentWords(activeParent);
    activeParent = filteredParent || null;
  }
  if (activeLeaf) {
    const filteredLeaf = filterSegmentWords(activeLeaf);
    activeLeaf = filteredLeaf || null;
  }

  const hasConcreteWordDetail = candidateDescriptors.some(
    (d) => !d.isUmbrella && !/^\d+$/.test(d.text)
  );
  const subjectHasSpecificNonUmbrella =
    (activeParent !== null && !isGenericUmbrellaTerm(activeParent)) ||
    (activeLeaf !== null &&
      !subjectParts.isSubtypeLeaf &&
      !isGenericUmbrellaTerm(activeLeaf));

  const prunedDescriptors = (
    cfg.pruneUmbrellaWords && (subjectHasSpecificNonUmbrella || hasConcreteWordDetail)
      ? candidateDescriptors.filter((d) => !d.isUmbrella)
      : candidateDescriptors
  )
    .slice(0, cfg.maxDetails)
    .map((d) => d.text);

  if (cfg.pruneUmbrellaWords && hasConcreteWordDetail) {
    if (activeLeaf !== null && isGenericUmbrellaTerm(activeLeaf)) {
      activeLeaf = null;
    }
    if (activeParent !== null && isGenericUmbrellaTerm(activeParent)) {
      activeParent = null;
    }
  }

  if (!activeParent && !activeLeaf && prunedDescriptors.length === 0) {
    activeLeaf = subjectParts.leafPart;
  }

  const dedupedDetails: string[] = [];
  const baseSubjectStr = [activeParent, activeLeaf].filter(Boolean).join('');
  for (const extra of prunedDescriptors) {
    if (
      !normalizedAlphaNum(`${baseSubjectStr}${dedupedDetails.join('')}`).includes(
        normalizedAlphaNum(extra)
      )
    ) {
      dedupedDetails.push(extra);
    }
  }

  let periodToken = periodInfo?.period ?? null;
  if (
    periodToken &&
    normalizedAlphaNum(`${baseSubjectStr}${dedupedDetails.join('')}`).includes(
      normalizedAlphaNum(periodToken)
    )
  ) {
    periodToken = null;
  }

  const buildCandidateString = (): string => {
    const parts = [
      ...(activeParent ? [activeParent] : []),
      ...(activeLeaf ? [activeLeaf] : []),
      ...dedupedDetails,
      ...(periodToken ? [periodToken] : []),
    ];
    return parts.join(cfg.separator).replace(/^[._\-\s]+|[._\-\s]+$/g, '');
  };

  if (cfg.maxLength > 0) {
    while (buildCandidateString().length > cfg.maxLength) {
      if (activeParent && activeLeaf && isGenericUmbrellaTerm(activeParent)) {
        activeParent = null;
        continue;
      }
      if (dedupedDetails.length > 0) {
        dedupedDetails.pop();
        continue;
      }
      if (activeParent && activeLeaf && !subjectParts.isSubtypeLeaf) {
        activeParent = null;
        continue;
      }
      break;
    }
  }

  const rawStem = buildCandidateString();
  const cleanStem = sanitizeWindowsName(
    rawStem,
    activeLeaf || activeParent || subjectParts.leafPart
  );
  if (!cleanStem || cleanStem === originalName) {
    return null;
  }

  const finalSubjectLabel = [activeParent, activeLeaf]
    .filter(Boolean)
    .join(cfg.separator);
  const reasonParts = [
    finalSubjectLabel ? `class "${finalSubjectLabel}"` : 'file context',
  ];
  if (dedupedDetails.length > 0) {
    reasonParts.push(`details "${dedupedDetails.join(cfg.separator)}"`);
  }
  if (periodInfo && periodToken) {
    reasonParts.push(`period "${periodToken}" from ${periodInfo.source}`);
  }

  return {
    suggestedOrig: cleanStem,
    reason: `Suggested name from ${reasonParts.join(' + ')}`,
  };
}

function computeNameCandidates(
  file: Pick<StagedFile, 'originalName' | 'ext'> & { sourcePath?: string },
  nameEntries: TreeNameMatchEntry[],
  ruleMatchedNodeIds: Set<string>,
  excludedNodeIds: Set<string>,
  allowedExtsByNodeId: Map<string, Set<string>>,
  routeOptions?: DeckRouteOptions,
  learnedAcronyms?: ReadonlySet<string>
): DeckRouteCandidate[] {
  if (nameEntries.length === 0) return [];
  const extLower = file.ext.toLowerCase();
  const fileToks = tokenizeForNameMatch(file.originalName, true);
  const sourceDirs = getSourceDirSegments(file.sourcePath, routeOptions);
  const parentFolder =
    sourceDirs.length > 0 ? sourceDirs[sourceDirs.length - 1] : '';
  const dirTokensList = sourceDirs.map((seg) => ({
    raw: seg,
    toks: tokenizeForNameMatch(seg, true),
  }));
  const folderToks =
    dirTokensList.length > 0 ? dirTokensList[dirTokensList.length - 1].toks : null;

  if (
    fileToks.tokenSet.size === 0 &&
    fileToks.subTokenSet.size === 0 &&
    (!folderToks || folderToks.tokenSet.size === 0)
  ) {
    return [];
  }

  const fileJoined = fileToks.ordered.join(' ');
  const candidates: DeckRouteCandidate[] = [];

  for (const entry of nameEntries) {
    // Disqualify classes whose excludeKeywords matched the filename
    if (excludedNodeIds.has(entry.nodeId)) {
      continue;
    }

    // Respect explicit extension restrictions configured on this class's Auto-Route rule
    const allowedExts = allowedExtsByNodeId.get(entry.nodeId);
    if (allowedExts && !allowedExts.has(extLower)) {
      continue;
    }

    // If a descendant already matched an explicit Auto-Route rule, don't hijack it onto the parent
    let hasDescendantRule = false;
    for (const ruleNodeId of ruleMatchedNodeIds) {
      if (entry.descendantIds.has(ruleNodeId)) {
        hasDescendantRule = true;
        break;
      }
    }
    if (hasDescendantRule) continue;

    const selfFileExact: string[] = [];
    const selfFileSub: string[] = [];
    const selfFolderMatched: string[] = [];

    for (const tok of entry.selfTokens) {
      if (fileToks.tokenSet.has(tok)) {
        selfFileExact.push(tok);
      } else if (fileToks.subTokenSet.has(tok)) {
        selfFileSub.push(tok);
      } else if (folderToks && folderToks.tokenSet.has(tok)) {
        selfFolderMatched.push(tok);
      } else {
        for (const fTok of fileToks.tokenSet) {
          if (isAbbrevForTargetWord(fTok, tok, learnedAcronyms)) {
            selfFileSub.push(tok);
            break;
          }
        }
      }
    }

    const extToken = extLower.replace(/^\./, '');
    const selfExtMatched =
      extToken.length >= 2 &&
      entry.ancestorGroups.length > 0 &&
      entry.selfTokens.includes(extToken);

    if (
      selfFileExact.length === 0 &&
      selfFileSub.length === 0 &&
      selfFolderMatched.length === 0 &&
      !selfExtMatched
    ) {
      continue;
    }

    // Walk upward through source directories matching ancestors, stopping when the branch ends or stops matching.
    // If immediate parent matches this node's own name (even if already matched in filename), start ancestors above it;
    // otherwise check immediate parent itself as the first ancestor (e.g. Reconciliation/HDFC_stmt.pdf).
    const parentMatchesSelf =
      selfFolderMatched.length > 0 ||
      Boolean(
        folderToks &&
          entry.selfTokens.some((tok) => folderToks.tokenSet.has(tok))
      );
    const matchedAncestorDirsRev: string[] = [];
    const folderAncHits = new Map<number, number>();
    if (dirTokensList.length > 0 && entry.ancestorGroups.length > 0) {
      let dirIdx = parentMatchesSelf
        ? dirTokensList.length - 2
        : dirTokensList.length - 1;
      let ancIdx = entry.ancestorGroups.length - 1;
      while (dirIdx >= 0 && ancIdx >= 0) {
        const dirInfo = dirTokensList[dirIdx];
        const ancGroup = entry.ancestorGroups[ancIdx];
        const ancHitCount = ancGroup.filter((tok) =>
          dirInfo.toks.tokenSet.has(tok)
        ).length;
        if (ancHitCount > 0) {
          matchedAncestorDirsRev.push(dirInfo.raw);
          folderAncHits.set(ancIdx, ancHitCount / ancGroup.length);
          dirIdx -= 1;
          ancIdx -= 1;
        } else {
          break;
        }
      }
    }
    const matchedSourceDirs = parentMatchesSelf && parentFolder
      ? [...matchedAncestorDirsRev.reverse(), parentFolder]
      : [...matchedAncestorDirsRev.reverse()];
    const matchedSourcePath =
      matchedSourceDirs.length > 0 ? matchedSourceDirs.join(' / ') : undefined;

    let matchedAncestorWeight = 0;
    let exactAncestorCount = 0;
    let unmatchedAncestorCount = 0;
    const matchedAncestorTokens: string[] = [];
    let ancestorFileMatched = false;
    for (let i = 0; i < entry.ancestorGroups.length; i++) {
      const ancGroup = entry.ancestorGroups[i];
      const fileHits = ancGroup.filter((tok) => fileToks.tokenSet.has(tok));
      const folderCoverageForAnc = folderAncHits.get(i) ?? 0;
      if (fileHits.length > 0) ancestorFileMatched = true;
      if (fileHits.length > 0 || folderCoverageForAnc > 0) {
        const cov = Math.max(
          fileHits.length / ancGroup.length,
          folderCoverageForAnc
        );
        matchedAncestorWeight += cov;
        if (cov >= 1) {
          exactAncestorCount += 1;
        }
        matchedAncestorTokens.push(fileHits[0] ?? ancGroup[0]);
      } else {
        unmatchedAncestorCount += 1;
      }
    }

    if (
      selfFileExact.length === 0 &&
      selfFileSub.length === 0 &&
      selfFolderMatched.length === 0 &&
      matchedAncestorWeight <= 0
    ) {
      continue;
    }

    let score = 0;
    let confidence: DeckRouteConfidence = 'medium';
    let confidenceReason = '';
    let isFolderOnlyMatch = false;
    const isParentClass = !entry.isLeaf;

    if (selfFileExact.length > 0) {
      const matchedCollapsedFull =
        Boolean(entry.collapsedAlias) &&
        fileToks.tokenSet.has(entry.collapsedAlias!);
      const fileCoverage = matchedCollapsedFull
        ? 1
        : selfFileExact.length / entry.selfTokens.length;
      const combinedSelfCount = new Set([...selfFileExact, ...selfFolderMatched]).size;
      const combinedCoverage = matchedCollapsedFull
        ? 1
        : combinedSelfCount / entry.selfTokens.length;
      const folderAncestorCount = folderAncHits.size;
      const hasHybridParentReinforcement =
        parentMatchesSelf &&
        (selfFolderMatched.length > 0 || folderAncestorCount > 0);

      score += Math.round(fileCoverage * 60) + selfFileExact.length * 20;
      if (fileCoverage === 1) {
        score += entry.isLeaf ? 140 : 40;
      } else if (combinedCoverage === 1 && parentMatchesSelf) {
        score += (entry.isLeaf ? 160 : 45) + selfFolderMatched.length * 20;
      } else if (hasHybridParentReinforcement) {
        score += Math.round(combinedCoverage * 50) + selfFolderMatched.length * 16;
      }
      if (entry.selfPhrase && fileJoined.includes(entry.selfPhrase)) {
        score += 18;
      }
      const ancWeightMultiplier = folderAncestorCount > 0 ? 60 : 45;
      const ancExactBonus = folderAncestorCount > 0 ? 20 : 10;
      score +=
        Math.round(matchedAncestorWeight * ancWeightMultiplier) +
        exactAncestorCount * ancExactBonus -
        unmatchedAncestorCount * 12;
      score += selfFolderMatched.length * 8;
      score += entry.isLeaf ? 20 : 0;

      if (isParentClass) {
        confidence = 'medium';
        confidenceReason = `Matched parent class "${entry.nodeName}" (has subfolders)`;
      } else if (fileCoverage === 1) {
        confidence = 'high';
        confidenceReason =
          matchedAncestorTokens.length > 0
            ? `Exact filename & parent match (${matchedAncestorTokens.join(', ')}) for "${entry.breadcrumb}"`
            : `Exact filename match for "${entry.nodeName}"`;
      } else if (combinedCoverage === 1 && folderAncestorCount >= 1) {
        confidence = 'high';
        confidenceReason = `Matched filename & folder path "${matchedSourcePath ?? parentFolder}" for "${entry.breadcrumb}"`;
      } else {
        confidence = 'medium';
        confidenceReason =
          combinedCoverage === 1 && parentMatchesSelf
            ? `Matched filename & source folder "${parentFolder}" for "${entry.nodeName}"`
            : `Partial name match (${selfFileExact.join(', ')}) for "${entry.nodeName}"`;
      }
    } else if (selfFileSub.length > 0) {
      const subCoverage = selfFileSub.length / entry.selfTokens.length;
      const hasStrongAncestorSupport =
        entry.isLeaf &&
        exactAncestorCount >= 1 &&
        subCoverage >= 1 &&
        unmatchedAncestorCount === 0;
      score +=
        Math.round(subCoverage * 40) +
        selfFileSub.length * 12 +
        Math.round(matchedAncestorWeight * (hasStrongAncestorSupport ? 60 : 20)) +
        (hasStrongAncestorSupport ? exactAncestorCount * 20 : 0) -
        unmatchedAncestorCount * 8 +
        selfFolderMatched.length * 8 +
        (entry.isLeaf ? 15 : 0);
      if (hasStrongAncestorSupport) {
        confidence = 'medium';
        confidenceReason = `Matched parent (${matchedAncestorTokens.join(', ')}) & abbreviated name (${selfFileSub.join(', ')}) for "${entry.breadcrumb}"`;
      } else {
        confidence = 'low';
        confidenceReason = `Weak partial prefix match (${selfFileSub.join(', ')}) in filename`;
      }
    } else if (selfFolderMatched.length > 0) {
      // Matched solely via source folder path (immediate parent + matching ancestor dirs)
      const folderCoverage = selfFolderMatched.length / entry.selfTokens.length;
      const folderAncestorCount = folderAncHits.size;
      const folderJoined = folderToks ? folderToks.ordered.join(' ') : '';
      const folderPhraseBonus =
        entry.selfPhrase && folderJoined.includes(entry.selfPhrase) ? 18 : 0;
      score +=
        Math.round(folderCoverage * 35) +
        selfFolderMatched.length * 14 +
        folderPhraseBonus +
        Math.round(matchedAncestorWeight * 60) +
        exactAncestorCount * 20 -
        unmatchedAncestorCount * 8 +
        (entry.isLeaf ? 15 : 0);
      isFolderOnlyMatch = true;
      if (folderAncestorCount >= 2) {
        confidence = 'high';
        confidenceReason = `Matched full folder path "${matchedSourcePath ?? parentFolder}" (not in filename)`;
      } else if (folderAncestorCount === 1) {
        confidence = 'medium';
        confidenceReason = `Matched parent & subfolder path "${matchedSourcePath ?? parentFolder}" (not in filename)`;
      } else {
        confidence = 'low';
        confidenceReason = `Guessed only from source folder "${parentFolder}" (not in filename)`;
      }
    } else {
      // Extension-leaf child matched via file extension + matched ancestor branch (e.g. `2.1 GSTR-1` -> `2.1.1 JSON`)
      const folderAncestorCount = folderAncHits.size;
      score +=
        (ancestorFileMatched ? 115 : 95) +
        Math.round(matchedAncestorWeight * 60) +
        exactAncestorCount * 20 -
        unmatchedAncestorCount * 8 +
        (entry.isLeaf ? 20 : 0);
      isFolderOnlyMatch = !ancestorFileMatched;
      confidence = ancestorFileMatched || folderAncestorCount >= 2 ? 'high' : 'medium';
      confidenceReason = ancestorFileMatched
        ? `Matched ancestor (${matchedAncestorTokens.join(', ')}) & extension "${extLower}" for "${entry.breadcrumb}"`
        : `Matched folder path "${matchedSourcePath ?? parentFolder}" & extension "${extLower}" for "${entry.breadcrumb}"`;
    }

    const matchedBy = [
      ...selfFileExact.map((t) => `name: ${t}`),
      ...selfFileSub.map((t) => `name~: ${t}`),
      ...selfFolderMatched.map((t) => `folder: ${t}`),
      ...(selfExtMatched ? [extLower] : []),
      ...(isFolderOnlyMatch && folderAncHits.size > 0
        ? matchedAncestorDirsRev.map((d) => `path: ${d}`)
        : []),
    ];

    candidates.push({
      nodeId: entry.nodeId,
      nodeName: entry.nodeName,
      breadcrumb: entry.breadcrumb,
      code: entry.code,
      matchedBy,
      matchKind: 'name',
      confidence,
      confidenceReason,
      ...(isParentClass ? { isParentClass: true } : {}),
      ...(isFolderOnlyMatch ? { isFolderOnlyMatch: true } : {}),
      ...(matchedSourcePath ? { matchedSourcePath } : {}),
      score,
    });
  }

  return candidates;
}

function matchFileAgainstCompiledRules(
  file: Pick<StagedFile, 'originalName' | 'ext'> & {
    id?: string;
    sourcePath?: string;
  },
  compiledRules: CompiledRuleEntry[],
  indexLookup?: {
    entriesBySegKey: Map<string, TreeIndexEntry>;
    metaByNodeId?: Map<string, TreeNodeMeta>;
    nameEntries?: TreeNameMatchEntry[];
    nameEntriesById?: Map<string, TreeNameMatchEntry>;
    smartContext?: SmartNameTreeContext;
    maxDepth: number;
    separator: string;
    routeOptions?: DeckRouteOptions;
  }
): DeckRouteSuggestion | null {
  const fullNameLower = `${file.originalName}${file.ext}`
    .normalize('NFC')
    .toLowerCase();
  const extLower = file.ext.toLowerCase();
  const sourceDirs = getSourceDirSegments(file.sourcePath, indexLookup?.routeOptions);

  const candidatesByNodeId = new Map<
    string,
    DeckRouteCandidate & { isLeaf: boolean; depth: number; order: number }
  >();
  const ruleMatchedNodeIds = new Set<string>();
  const excludedNodeIds = new Set<string>();
  const allowedExtsByNodeId = new Map<string, Set<string>>();
  for (const entry of compiledRules) {
    if (entry.rule.extensions.length > 0) {
      allowedExtsByNodeId.set(entry.nodeId, new Set(entry.rule.extensions));
    }
  }
  let orderCounter = 0;

  for (const entry of compiledRules) {
    const { rule, compiledKeywords, compiledExcludes } = entry;
    if (compiledExcludes.some((rx) => rx.test(fullNameLower))) {
      excludedNodeIds.add(entry.nodeId);
      continue;
    }

    if (rule.keywords.length === 0 && rule.extensions.length === 0) {
      continue;
    }

    if (rule.extensions.length > 0 && !rule.extensions.includes(extLower)) {
      continue;
    }

    const matchedKeywords: string[] = [];
    for (const kw of compiledKeywords) {
      if (kw.regex && kw.regex.test(fullNameLower)) {
        matchedKeywords.push(kw.raw);
      }
    }

    if (rule.keywords.length > 0) {
      if (rule.matchMode === 'all' && matchedKeywords.length < rule.keywords.length) {
        continue;
      }
      if (rule.matchMode === 'any' && matchedKeywords.length === 0) {
        continue;
      }
    }

    const isExtensionOnlyRule = rule.keywords.length === 0;
    const matchedChars = matchedKeywords.reduce((sum, kw) => sum + kw.length, 0);
    const isFullKeywordMatch =
      rule.keywords.length > 0 &&
      (rule.matchMode === 'all' || matchedKeywords.length === rule.keywords.length);
    const score = isExtensionOnlyRule
      ? 68
      : matchedKeywords.length * 100 +
        matchedChars * 5 +
        (rule.extensions.length > 0 ? 40 : 0) +
        (isFullKeywordMatch ? 80 : 0) +
        entry.depth * 10;

    const matchedBy = [
      ...matchedKeywords,
      ...(rule.extensions.length > 0 ? [extLower] : []),
    ];
    const isPartialAnyRule =
      rule.matchMode === 'any' &&
      rule.keywords.length > 1 &&
      matchedKeywords.length < rule.keywords.length;
    const ruleConfidence: DeckRouteConfidence = isExtensionOnlyRule
      ? 'low'
      : isPartialAnyRule
        ? 'medium'
        : 'high';
    const ruleConfidenceReason = isExtensionOnlyRule
      ? `Extension-only Auto-Route rule (${extLower})`
      : isPartialAnyRule
        ? `Partial Auto-Route rule match (${matchedKeywords.join(', ')})`
        : `Matched Auto-Route rule (${matchedBy.join(', ')})`;

    ruleMatchedNodeIds.add(entry.nodeId);
    candidatesByNodeId.set(entry.nodeId, {
      nodeId: entry.nodeId,
      nodeName: entry.nodeName,
      breadcrumb: entry.breadcrumb,
      code: entry.code,
      matchedBy,
      matchKind: 'rule',
      confidence: ruleConfidence,
      confidenceReason: ruleConfidenceReason,
      ...(entry.isLeaf ? {} : { isParentClass: true }),
      score,
      isLeaf: entry.isLeaf,
      depth: entry.depth,
      order: orderCounter++,
    });
  }

  const nameCandidates = indexLookup?.nameEntries
    ? computeNameCandidates(
        file,
        indexLookup.nameEntries,
        ruleMatchedNodeIds,
        excludedNodeIds,
        allowedExtsByNodeId,
        indexLookup.routeOptions,
        indexLookup.smartContext?.learnedAcronyms
      )
    : [];

  for (const nc of nameCandidates) {
    const existing = candidatesByNodeId.get(nc.nodeId);
    if (existing) {
      const wasExtOnly = existing.score === 68 && existing.confidence === 'low' && existing.matchedBy.length === 1;
      existing.score = Math.max(existing.score, nc.score) + (wasExtOnly ? 10 : 25);
      if (nc.confidence === 'high' || (!wasExtOnly && existing.confidence === 'high')) {
        existing.confidence = 'high';
      } else if (nc.confidence === 'medium' && existing.confidence === 'low') {
        existing.confidence = 'medium';
      }
      if (nc.matchedSourcePath) {
        existing.matchedSourcePath = nc.matchedSourcePath;
      }
      for (const reason of nc.matchedBy) {
        if (!existing.matchedBy.includes(reason)) {
          existing.matchedBy.push(reason);
        }
      }
      existing.confidenceReason = wasExtOnly
        ? `${nc.confidenceReason} + ${existing.confidenceReason}`
        : `Matched Auto-Route rule and class name (${existing.matchedBy.join(', ')})`;
    } else {
      const entryMeta =
        indexLookup?.nameEntriesById?.get(nc.nodeId) ??
        indexLookup?.nameEntries?.find((e) => e.nodeId === nc.nodeId);
      candidatesByNodeId.set(nc.nodeId, {
        ...nc,
        isLeaf: entryMeta?.isLeaf ?? true,
        depth: entryMeta?.depth ?? 0,
        order: orderCounter++,
      });
    }
  }

  const sorted = [...candidatesByNodeId.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.isLeaf !== b.isLeaf) return a.isLeaf ? -1 : 1;
    if (a.depth !== b.depth) return a.depth - b.depth;
    return a.order - b.order;
  });

  const toCandidate = (
    c: DeckRouteCandidate
  ): DeckRouteCandidate => ({
    nodeId: c.nodeId,
    nodeName: c.nodeName,
    breadcrumb: c.breadcrumb,
    code: c.code,
    matchedBy: c.matchedBy,
    matchKind: c.matchKind,
    confidence: c.confidence,
    confidenceReason: c.confidenceReason,
    ...(c.isParentClass ? { isParentClass: true } : {}),
    ...(c.isFolderOnlyMatch ? { isFolderOnlyMatch: true } : {}),
    ...(c.matchedSourcePath ? { matchedSourcePath: c.matchedSourcePath } : {}),
    ...(c.cleanedOrig !== undefined ? { cleanedOrig: c.cleanedOrig } : {}),
    ...(c.suggestedOrig !== undefined ? { suggestedOrig: c.suggestedOrig } : {}),
    ...(c.suggestedNameReason !== undefined
      ? { suggestedNameReason: c.suggestedNameReason }
      : {}),
    score: c.score,
  });

  const getPathNames = (nodeId: string, fallbackName: string): string[] =>
    indexLookup?.metaByNodeId?.get(nodeId)?.pathNames ??
    indexLookup?.nameEntriesById?.get(nodeId)?.pathNames ??
    [fallbackName];

  const enrichCand = (
    c: DeckRouteCandidate,
    origInput: string = file.originalName
  ): DeckRouteCandidate => {
    const pathNames = getPathNames(c.nodeId, c.nodeName);
    const baseCfg = indexLookup?.routeOptions?.smartNameConfig;
    const perFileCfg = file.id
      ? indexLookup?.routeOptions?.smartNameConfigByFileId?.[file.id]
      : undefined;
    const resolvedCfg =
      perFileCfg !== undefined
        ? { ...(baseCfg ?? {}), ...perFileCfg }
        : baseCfg;
    const nameInfo = buildSuggestedFileStem({
      originalName: origInput,
      ext: file.ext,
      pathNames,
      nodeName: c.nodeName,
      confidence: c.confidence,
      matchedBy: c.matchedBy,
      sourceDirs,
      smartContext: indexLookup?.smartContext,
      smartNameConfig: resolvedCfg,
    });
    return nameInfo
      ? {
          ...c,
          suggestedOrig: nameInfo.suggestedOrig,
          suggestedNameReason: nameInfo.reason,
        }
      : c;
  };

  const rawIndexMatch = indexLookup
    ? matchLeadingIndexAgainstTree(
        file.originalName,
        indexLookup.entriesBySegKey,
        indexLookup.maxDepth,
        indexLookup.separator
      )
    : null;

  // If leading-index matching only fell back to a non-leaf parent + sequence number
  // (e.g. `2.12_gstr1_may26` -> root `2 GSTR` + seq `12` because `2.12` doesn't exist),
  // prefer an explicit rule/name match on a descendant node inside that parent's subtree.
  const indexMatch = (() => {
    if (!rawIndexMatch) return null;
    if (!rawIndexMatch.entry.isLeaf && rawIndexMatch.parsedSeq !== undefined) {
      const descIds = indexLookup?.metaByNodeId?.get(rawIndexMatch.entry.nodeId)?.descendantIds;
      if (descIds && sorted.some((c) => descIds.has(c.nodeId))) {
        return null;
      }
    }
    return rawIndexMatch;
  })();

  if (indexMatch) {
    const indexLabel = indexMatch.needsIndexFix
      ? `fix index ${indexMatch.detectedPrefix}`
      : `index ${indexMatch.detectedPrefix}`;
    const indexConfidenceReason = indexMatch.needsIndexFix
      ? `Leading index "${indexMatch.detectedPrefix}" will be corrected to "${indexMatch.entry.code}"`
      : `Matched leading class index "${indexMatch.detectedPrefix}"`;
    const isParentClass = !indexMatch.entry.isLeaf;
    const existing = candidatesByNodeId.get(indexMatch.entry.nodeId);
    const primaryBase: DeckRouteCandidate = existing
      ? {
          nodeId: existing.nodeId,
          nodeName: existing.nodeName,
          breadcrumb: existing.breadcrumb,
          code: existing.code,
          matchedBy: [indexLabel, ...existing.matchedBy],
          matchKind: 'both',
          confidence: 'high',
          confidenceReason: indexConfidenceReason,
          ...(isParentClass ? { isParentClass: true } : {}),
          score: existing.score + indexMatch.score,
        }
      : {
          nodeId: indexMatch.entry.nodeId,
          nodeName: indexMatch.entry.nodeName,
          breadcrumb: indexMatch.entry.breadcrumb,
          code: indexMatch.entry.code,
          matchedBy: [indexLabel],
          matchKind: 'index',
          confidence: 'high',
          confidenceReason: indexConfidenceReason,
          ...(isParentClass ? { isParentClass: true } : {}),
          score: indexMatch.score,
        };
    const primaryEnriched =
      indexMatch.cleanedOrig.trim().length > 0
        ? enrichCand(primaryBase, indexMatch.cleanedOrig)
        : primaryBase;
    const primary: DeckRouteCandidate = {
      ...primaryEnriched,
      cleanedOrig: indexMatch.cleanedOrig,
    };

    const otherTop = sorted
      .filter((c) => c.nodeId !== primary.nodeId)
      .slice(0, 2)
      .map((cand) => toCandidate(enrichCand(cand)));
    const topOptions = [primary, ...otherTop];

    return {
      ...primary,
      detectedPrefix: indexMatch.detectedPrefix,
      needsIndexFix: indexMatch.needsIndexFix,
      parsedSeq: indexMatch.parsedSeq,
      topOptions,
    };
  }

  if (candidatesByNodeId.size === 0) return null;

  const best = sorted[0];
  const alternates: DeckRouteCandidate[] = sorted
    .slice(1)
    .filter(
      (cand) => cand.score >= best.score * 0.92 || best.score - cand.score <= 20
    )
    .slice(0, 2)
    .map((cand) => toCandidate(enrichCand(cand)));

  let finalConfidence = best.confidence;
  let finalReason = best.confidenceReason;
  if (alternates.length > 0 && best.matchKind === 'name' && finalConfidence === 'high') {
    finalConfidence = 'medium';
    const altNames = [best, ...alternates]
      .map((a) => `${a.code} ${a.nodeName}`)
      .join(', ');
    finalReason = `Multiple folders matched closely (${altNames})`;
  }

  const primaryBest: DeckRouteCandidate = enrichCand({
    ...toCandidate(best),
    confidence: finalConfidence,
    confidenceReason: finalReason,
  });
  const topOptions: DeckRouteCandidate[] = [
    primaryBest,
    ...sorted.slice(1, 3).map((cand) => toCandidate(enrichCand(cand))),
  ];

  return {
    ...primaryBest,
    ...(alternates.length > 0 ? { alternates } : {}),
    topOptions,
  };
}

export function matchStagedFileToTree(
  file: Pick<StagedFile, 'originalName' | 'ext'> & {
    id?: string;
    sourcePath?: string;
  },
  tree: ClassNode[],
  separator = '.',
  routeOptions?: DeckRouteOptions
): DeckRouteSuggestion | null {
  const {
    entriesBySegKey,
    metaByNodeId,
    nameEntries,
    nameEntriesById,
    smartContext,
    maxDepth,
  } = buildTreeIndexLookup(tree, separator);
  return matchFileAgainstCompiledRules(
    file,
    compileTreeAutoRules(tree, separator, metaByNodeId),
    {
      entriesBySegKey,
      metaByNodeId,
      nameEntries,
      nameEntriesById,
      smartContext,
      maxDepth,
      separator,
      routeOptions,
    }
  );
}

export function computeDeckRouteSuggestions(
  files: StagedFile[],
  tree: ClassNode[],
  separator = '.',
  routeOptions?: DeckRouteOptions
): Record<string, DeckRouteSuggestion> {
  const out: Record<string, DeckRouteSuggestion> = {};
  const {
    entriesBySegKey,
    metaByNodeId,
    nameEntries,
    nameEntriesById,
    smartContext,
    maxDepth,
  } = buildTreeIndexLookup(tree, separator);
  const compiledRules = compileTreeAutoRules(tree, separator, metaByNodeId);
  if (
    compiledRules.length === 0 &&
    entriesBySegKey.size === 0 &&
    nameEntries.length === 0
  ) {
    return out;
  }
  for (const file of files) {
    const match = matchFileAgainstCompiledRules(file, compiledRules, {
      entriesBySegKey,
      metaByNodeId,
      nameEntries,
      nameEntriesById,
      smartContext,
      maxDepth,
      separator,
      routeOptions,
    });
    if (match) {
      out[file.id] = match;
    }
  }
  return out;
}

export function reorderStagedFiles(
  files: StagedFile[],
  draggedId: string,
  targetId: string
): StagedFile[] {
  if (draggedId === targetId) return files;
  const fromIdx = files.findIndex((f) => f.id === draggedId);
  const toIdx = files.findIndex((f) => f.id === targetId);
  if (fromIdx === -1 || toIdx === -1) return files;
  const next = [...files];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export function stepStagedFileOrder(
  files: StagedFile[],
  fileId: string,
  delta: -1 | 1
): StagedFile[] {
  const idx = files.findIndex((f) => f.id === fileId);
  if (idx === -1) return files;
  const targetIdx = idx + delta;
  if (targetIdx < 0 || targetIdx >= files.length) return files;
  const next = [...files];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  return next;
}
