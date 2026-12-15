import type { SchemaBlock } from './types';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

function cleanWindowsChars(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
}

function applyWindowsSegmentRules(segment: string): string {
  let out = segment;

  const dotIdx = out.indexOf('.');
  const baseUpper = (dotIdx === -1 ? out : out.slice(0, dotIdx)).toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(baseUpper)) {
    out = dotIdx === -1 ? `${out}_` : `${out.slice(0, dotIdx)}_${out.slice(dotIdx)}`;
  }

  // Cap single path segment safely within NTFS 255-char limit while keeping extension
  if (out.length > 240) {
    const extDot = out.lastIndexOf('.');
    if (extDot > 0 && out.length - extDot <= 24) {
      const ext = out.slice(extDot);
      const truncatedStem = out
        .slice(0, 240 - ext.length)
        .replace(/[. ]+$/g, '');
      out = truncatedStem ? `${truncatedStem}${ext}` : '';
    } else {
      out = out.slice(0, 240).replace(/[. ]+$/g, '');
    }
  }

  return out;
}

/**
 * Sanitizes a single path segment (folder name or filename stem/full name)
 * so it is safe on Windows NTFS and POSIX filesystems.
 */
export function sanitizeWindowsName(raw: string, fallback = 'untitled'): string {
  const rawFallback = cleanWindowsChars(fallback) || 'untitled';
  const safeFallback = applyWindowsSegmentRules(rawFallback) || 'untitled';
  const cleanedRaw = cleanWindowsChars(raw) || safeFallback;
  return applyWindowsSegmentRules(cleanedRaw) || safeFallback;
}

export function formatSequence(seq: number, padWidth = 1): string {
  const width = Math.max(1, Math.min(10, Math.floor(padWidth)));
  return String(Math.max(0, Math.floor(seq))).padStart(width, '0');
}

export function formatDateYMD(ms: number): string {
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const d = new Date(safeMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatFolderName(
  pattern: string,
  vars: { code: string; index: number; name: string }
): string {
  const raw = pattern.replace(/\{(code|index|name|class)\}/g, (_m, key: string) => {
    switch (key) {
      case 'code':
        return vars.code;
      case 'index':
        return String(vars.index);
      case 'name':
      case 'class':
        return vars.name;
      default:
        return '';
    }
  });

  return sanitizeWindowsName(raw, vars.code || 'class');
}

export interface FilePatternVars {
  code: string;
  className: string;
  seq: number;
  defaultPadding: number;
  orig: string;
  tag?: string;
  mtimeMs: number;
  ext: string;
  nowMs?: number;
}

export function formatFileName(pattern: string, vars: FilePatternVars): string {
  let effectivePattern = pattern.trim() || '{code}.{seq}_{orig}{ext}';
  const origValue = vars.orig.trim();
  const tagValue = (vars.tag ?? '').trim();
  const fileDate = formatDateYMD(vars.mtimeMs);
  const todayDate = formatDateYMD(vars.nowMs ?? Date.now());

  // Strip omitted {tag} / {orig} and an adjacent separator from the template before replacing
  // values, so intentional double underscores/dashes inside {orig} are never altered.
  if (!tagValue && effectivePattern.includes('{tag}')) {
    effectivePattern = effectivePattern
      .replace(/([._\-\s])?\{tag\}([._\-\s])?/g, (_m, left?: string, right?: string) =>
        left && right ? left : ''
      );
  }
  if (!origValue && effectivePattern.includes('{orig}')) {
    effectivePattern = effectivePattern
      .replace(/([._\-\s])?\{orig\}([._\-\s])?/g, (_m, left?: string, right?: string) =>
        left && right ? left : ''
      );
  }

  let rendered = effectivePattern.replace(
    /\{(code|class|name|orig|tag|date|today|ext)\}|\{seq(?::(\d+))?\}/g,
    (_match, key?: string, widthStr?: string) => {
      if (!key) {
        const width = widthStr ? Number.parseInt(widthStr, 10) : vars.defaultPadding;
        return formatSequence(vars.seq, width);
      }
      switch (key) {
        case 'code':
          return vars.code;
        case 'class':
        case 'name':
          return vars.className;
        case 'orig':
          return origValue;
        case 'tag':
          return tagValue;
        case 'date':
          return fileDate;
        case 'today':
          return todayDate;
        case 'ext':
          return vars.ext;
        default:
          return '';
      }
    }
  );

  if (vars.ext && rendered.toLowerCase().endsWith(vars.ext.toLowerCase())) {
    const stem = rendered
      .slice(0, rendered.length - vars.ext.length)
      .replace(/^[._\-\s]+|[._\-\s]+$/g, '');
    if (!stem) {
      rendered = `${vars.code}.${vars.seq}${vars.ext}`;
    }
  }

  return sanitizeWindowsName(rendered, `${vars.code}.${vars.seq}${vars.ext}`);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type OptionalSlotMode = 'omit' | 'single-token' | 'multi-non-digit';

function buildSeqExtractorRegexWithMode(
  nodeCode: string,
  fileBlocks: SchemaBlock[],
  separator: string,
  beforeMode: OptionalSlotMode
): RegExp | null {
  const explicitSeqIdx = fileBlocks.findIndex((b) => b.kind === 'seq');
  const numberIdx = fileBlocks.findIndex((b) => b.kind === 'number');
  const targetIdx = explicitSeqIdx !== -1 ? explicitSeqIdx : numberIdx;
  if (targetIdx === -1) return null;

  const escCode = escapeRegExp(nodeCode);
  const escSep = escapeRegExp(separator);
  const isOptionalSlot = (block: SchemaBlock | undefined): boolean =>
    Boolean(
      block &&
        (block.kind === 'field' ||
          block.kind === 'ancestor_field' ||
          block.kind === 'period' ||
          block.kind === 'orig')
    );

  // Mirror renderBlocks() separator collapsing for prefix tokens before targetIdx when optional slots are omitted
  const renderPrefixWithoutOptionals = (): string => {
    type Tok =
      | { kind: 'pat'; text: string }
      | { kind: 'sep'; text: string }
      | { kind: 'omitted' };
    const tokens: Tok[] = [];
    for (let i = 0; i < targetIdx; i++) {
      const b = fileBlocks[i];
      if (b.kind === 'number') {
        tokens.push({ kind: 'pat', text: escCode });
      } else if (b.kind === 'seq') {
        tokens.push({ kind: 'pat', text: '\\d+' });
      } else if (b.kind === 'date') {
        tokens.push({ kind: 'pat', text: '\\d{4}-\\d{2}-\\d{2}' });
      } else if (isOptionalSlot(b)) {
        tokens.push({ kind: 'omitted' });
      } else if (b.kind === 'text') {
        const sanitizedText = b.value
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
          .replace(/\s+/g, ' ');
        if (/^[._\-\s]+$/.test(sanitizedText)) {
          tokens.push({ kind: 'sep', text: escapeRegExp(sanitizedText) });
        } else {
          tokens.push({ kind: 'pat', text: escapeRegExp(sanitizedText) });
        }
      }
    }

    const out: string[] = [];
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (tok.kind === 'pat') {
        out.push(tok.text);
        i += 1;
        continue;
      }
      if (tok.kind === 'omitted') {
        i += 1;
        continue;
      }
      const seps: string[] = [];
      let sawOmitted = false;
      while (i < tokens.length && tokens[i].kind !== 'pat') {
        if (tokens[i].kind === 'sep') seps.push((tokens[i] as { kind: 'sep'; text: string }).text);
        if (tokens[i].kind === 'omitted') sawOmitted = true;
        i += 1;
      }
      // Target block always acts as the right-hand value after prefix
      const hasLeftVal = out.length > 0;
      if (!hasLeftVal) continue;
      if (sawOmitted && seps.length > 0) {
        out.push(seps[seps.length - 1]);
      } else {
        out.push(...seps);
      }
    }
    return out.join('');
  };

  const slotPattern = (mode: OptionalSlotMode): string => {
    if (mode === 'single-token') return '[^._\\-\\s]+';
    if (mode === 'multi-non-digit') return '[^\\d._\\-\\s][^._\\-\\s]*(?:[._\\-\\s]+[^._\\-\\s]+)*?';
    return '.*?';
  };

  const appendTrailingSegments = (
    startIdx: number,
    endIdx: number
  ): string => {
    let chunk = '';
    for (let i = startIdx; i <= endIdx; i++) {
      const b = fileBlocks[i];
      if (b.kind === 'number') {
        chunk += escCode;
      } else if (b.kind === 'seq') {
        chunk += '\\d+';
      } else if (b.kind === 'text') {
        const sanitizedText = b.value
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
          .replace(/\s+/g, ' ');
        const next = i < endIdx ? fileBlocks[i + 1] : undefined;
        if (
          isOptionalSlot(next) &&
          /^[._\-\s]+$/.test(sanitizedText)
        ) {
          chunk += `(?:${escapeRegExp(sanitizedText)}.*?)?`;
          i += 1;
        } else {
          chunk += escapeRegExp(sanitizedText);
        }
      } else if (isOptionalSlot(b)) {
        const next = i < endIdx ? fileBlocks[i + 1] : undefined;
        if (next && next.kind === 'text' && /^[._\-\s]+$/.test(next.value)) {
          const escTrail = escapeRegExp(next.value.replace(/\s+/g, ' '));
          chunk += `(?:.*?${escTrail})?`;
          i += 1;
        } else {
          chunk += '.*?';
        }
      } else if (b.kind === 'date') {
        chunk += '\\d{4}-\\d{2}-\\d{2}';
      }
    }
    return chunk;
  };

  const appendPrefixWithOptionalSlots = (): string => {
    if (beforeMode === 'omit') {
      return renderPrefixWithoutOptionals();
    }
    const slotRe = slotPattern(beforeMode);
    let chunk = '';
    for (let i = 0; i < targetIdx; i++) {
      const b = fileBlocks[i];
      if (b.kind === 'number') {
        chunk += escCode;
      } else if (b.kind === 'seq') {
        chunk += '\\d+';
      } else if (b.kind === 'date') {
        chunk += '\\d{4}-\\d{2}-\\d{2}';
      } else if (b.kind === 'text') {
        const sanitizedText = b.value
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
          .replace(/\s+/g, ' ');
        const next = i < targetIdx - 1 ? fileBlocks[i + 1] : undefined;
        if (isOptionalSlot(next) && /^[._\-\s]+$/.test(sanitizedText)) {
          chunk += `(?:${escapeRegExp(sanitizedText)}${slotRe})?`;
          i += 1;
        } else {
          chunk += escapeRegExp(sanitizedText);
        }
      } else if (isOptionalSlot(b)) {
        const next = i < targetIdx - 1 ? fileBlocks[i + 1] : undefined;
        if (next && next.kind === 'text' && /^[._\-\s]+$/.test(next.value)) {
          const escTrail = escapeRegExp(next.value.replace(/\s+/g, ' '));
          chunk += `(?:${slotRe}${escTrail})?`;
          i += 1;
        } else {
          chunk += `(?:${slotRe})?`;
        }
      }
    }
    return chunk;
  };

  let pat = '^';
  pat += appendPrefixWithOptionalSlots();

  const targetBlock = fileBlocks[targetIdx];
  if (targetBlock.kind === 'seq') {
    pat += '(\\d+)';
  } else {
    // Smart {number} emits <code><sep><seq> when {seq} is not separate
    pat += nodeCode ? `${escCode}${escSep}(\\d+)` : '(\\d+)';
  }

  if (targetIdx < fileBlocks.length - 1) {
    pat += appendTrailingSegments(targetIdx + 1, fileBlocks.length - 1);
  }
  pat += '(?:\\.[^.\\/]+)?$';

  return new RegExp(pat);
}

/**
 * Inspects existing filenames in a class folder and returns the highest
 * sequence number found at the configured schema sequence slot (or `<nodeCode><sep><digits>`).
 */
export function extractExistingMaxSeq(
  existingNames: string[],
  nodeCode: string,
  fileBlocks?: SchemaBlock[],
  separator = '.'
): number {
  const regexes: RegExp[] = [];
  let allowGenericFallback = true;

  if (fileBlocks && fileBlocks.length > 0) {
    const explicitSeqIdx = fileBlocks.findIndex((b) => b.kind === 'seq');
    const numberIdx = fileBlocks.findIndex((b) => b.kind === 'number');
    const targetIdx = explicitSeqIdx !== -1 ? explicitSeqIdx : numberIdx;
    if (targetIdx !== -1) {
      const hasOptionalBeforeTarget = fileBlocks
        .slice(0, targetIdx)
        .some(
          (b) =>
            b.kind === 'field' ||
            b.kind === 'ancestor_field' ||
            b.kind === 'period' ||
            b.kind === 'orig'
        );
      // Wait to run generic fallback if an optional numeric field sits strictly between number and seq
      const hasFieldBetweenNumberAndSeq =
        numberIdx !== -1 &&
        explicitSeqIdx > numberIdx &&
        fileBlocks
          .slice(numberIdx + 1, explicitSeqIdx)
          .some((b) => b.kind === 'field' || b.kind === 'ancestor_field');
      allowGenericFallback = !hasFieldBetweenNumberAndSeq;

      const omittedRe = buildSeqExtractorRegexWithMode(
        nodeCode,
        fileBlocks,
        separator,
        'omit'
      );
      if (omittedRe) regexes.push(omittedRe);
      if (hasOptionalBeforeTarget) {
        const singleTokRe = buildSeqExtractorRegexWithMode(
          nodeCode,
          fileBlocks,
          separator,
          'single-token'
        );
        const multiWordRe = buildSeqExtractorRegexWithMode(
          nodeCode,
          fileBlocks,
          separator,
          'multi-non-digit'
        );
        if (singleTokRe) regexes.push(singleTokRe);
        if (multiWordRe) regexes.push(multiWordRe);
      }
    }
  }

  if (allowGenericFallback && nodeCode) {
    const sepParts = separator ? nodeCode.split(separator) : [nodeCode];
    const escFlexibleCode =
      sepParts.length > 1
        ? sepParts.map(escapeRegExp).join('[._\\-]')
        : escapeRegExp(nodeCode);
    // Require a non-digit separator after nodeCode so "3.1.10" does not match "3.1.1"
    regexes.push(new RegExp(`^${escFlexibleCode}[._\\-\\s]+(\\d+)`));
  }

  if (regexes.length === 0) return 0;

  let maxSeq = 0;
  for (const name of existingNames) {
    for (const regex of regexes) {
      const match = regex.exec(name);
      if (match && match[1]) {
        const val = Number.parseInt(match[1], 10);
        if (Number.isFinite(val) && val > maxSeq) {
          maxSeq = val;
        }
        break;
      }
    }
  }
  return maxSeq;
}
