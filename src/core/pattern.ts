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

/**
 * Sanitizes a single path segment (folder name or filename stem/full name)
 * so it is safe on Windows NTFS and POSIX filesystems.
 */
export function sanitizeWindowsName(raw: string, fallback = 'untitled'): string {
  const safeFallback = cleanWindowsChars(fallback) || 'untitled';
  let cleaned = cleanWindowsChars(raw) || safeFallback;

  const dotIdx = cleaned.indexOf('.');
  const baseUpper = (dotIdx === -1 ? cleaned : cleaned.slice(0, dotIdx)).toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(baseUpper)) {
    cleaned = dotIdx === -1 ? `${cleaned}_` : `${cleaned.slice(0, dotIdx)}_${cleaned.slice(dotIdx)}`;
  }

  // Cap single path segment safely within NTFS 255-char limit while keeping extension
  if (cleaned.length > 240) {
    const extDot = cleaned.lastIndexOf('.');
    if (extDot > 0 && cleaned.length - extDot <= 24) {
      const ext = cleaned.slice(extDot);
      const truncatedStem = cleaned
        .slice(0, 240 - ext.length)
        .replace(/[. ]+$/g, '');
      cleaned = truncatedStem ? `${truncatedStem}${ext}` : safeFallback;
    } else {
      cleaned = cleaned.slice(0, 240).replace(/[. ]+$/g, '') || safeFallback;
    }
  }

  return cleaned || safeFallback;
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

function buildSeqExtractorRegex(
  nodeCode: string,
  fileBlocks: SchemaBlock[],
  separator: string
): RegExp | null {
  const explicitSeqIdx = fileBlocks.findIndex((b) => b.kind === 'seq');
  const numberIdx = fileBlocks.findIndex((b) => b.kind === 'number');
  const targetIdx = explicitSeqIdx !== -1 ? explicitSeqIdx : numberIdx;
  if (targetIdx === -1) return null;

  const escCode = escapeRegExp(nodeCode);
  const escSep = escapeRegExp(separator);
  let pat = '^';

  for (let i = 0; i <= targetIdx; i++) {
    const b = fileBlocks[i];
    if (i === targetIdx) {
      if (b.kind === 'seq') {
        pat += '(\\d+)';
      } else {
        // Smart {number} emits <code><sep><seq> when {seq} is not separate
        pat += nodeCode ? `${escCode}${escSep}(\\d+)` : '(\\d+)';
      }
      break;
    }

    if (b.kind === 'number') {
      pat += escCode;
    } else if (b.kind === 'text') {
      const sanitizedText = b.value
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
        .replace(/\s+/g, ' ');
      const next = fileBlocks[i + 1];
      if (
        next &&
        (next.kind === 'field' || next.kind === 'ancestor_field') &&
        /^[._\-\s]+$/.test(sanitizedText)
      ) {
        pat += `(?:${escapeRegExp(sanitizedText)}.*?)?`;
        i += 1;
      } else {
        pat += escapeRegExp(sanitizedText);
      }
    } else if (b.kind === 'field' || b.kind === 'ancestor_field') {
      const next = fileBlocks[i + 1];
      if (next && next.kind === 'text' && /^[._\-\s]+$/.test(next.value)) {
        const escTrail = escapeRegExp(next.value.replace(/\s+/g, ' '));
        pat += `(?:.*?${escTrail})?`;
        i += 1;
      } else {
        pat += '.*?';
      }
    } else if (b.kind === 'date') {
      pat += '\\d{4}-\\d{2}-\\d{2}';
    } else if (b.kind === 'orig') {
      pat += '.*?';
    }
  }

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
  const blockRegex =
    fileBlocks && fileBlocks.length > 0
      ? buildSeqExtractorRegex(nodeCode, fileBlocks, separator)
      : null;

  let regex = blockRegex;
  if (!regex) {
    if (!nodeCode) return 0;
    const escaped = escapeRegExp(nodeCode);
    // Require a non-digit separator after nodeCode so "3.1.10" does not match "3.1.1"
    regex = new RegExp(`^${escaped}[._\\-\\s]+(\\d+)`);
  }

  let maxSeq = 0;
  for (const name of existingNames) {
    const match = regex.exec(name);
    if (match && match[1]) {
      const val = Number.parseInt(match[1], 10);
      if (Number.isFinite(val) && val > maxSeq) {
        maxSeq = val;
      }
    }
  }
  return maxSeq;
}
