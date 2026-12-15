import {
  extractAllPeriodsFromText,
  extractPeriodForSchema,
  formatParsedPeriod,
  type ParsedPeriod,
} from './period';
import type {
  OrigFormatMode,
  OrigPeriodStyle,
  OrigSeparatorMode,
} from './types';

export const CANONICAL_UPPER_ACRONYMS = new Set([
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
  'pdf',
  'csv',
  'xlsx',
  'docx',
  'pptx',
  'hdfc',
  'icici',
  'sbi',
  'idfc',
  'hsbc',
  'rbl',
  'pnb',
]);

export const NON_ACRONYM_CONSONANT_WORDS = new Set([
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

export const MINOR_TITLE_CONNECTORS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'by',
  'for',
  'from',
  'in',
  'into',
  'of',
  'on',
  'or',
  'the',
  'to',
  'via',
  'with',
]);

export interface FormatOrigOptions {
  format?: OrigFormatMode;
  separator?: OrigSeparatorMode;
  periodStyle?: OrigPeriodStyle;
  stripPeriod?: boolean;
  learnedAcronyms?: ReadonlySet<string>;
}

type StemToken =
  | { kind: 'word'; text: string }
  | { kind: 'sep'; text: string }
  | { kind: 'period'; text: string; parsed: ParsedPeriod };

function stripPeriodSpansCleanly(
  text: string,
  spans: Array<[number, number]>,
  fallbackSep = ' '
): string {
  if (spans.length === 0) return text;
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let out = '';
  let cur = 0;

  for (const [rawStart, rawEnd] of sorted) {
    let start = rawStart;
    let end = rawEnd;
    if (start < cur) {
      start = cur;
    }
    if (end <= start) continue;

    const beforeChunk = text.slice(cur, start);
    const afterChunk = text.slice(end);
    const beforeHasContent =
      beforeChunk.replace(/[._\-\s]+$/g, '').length > 0 || out.length > 0;
    const afterTrimmed = afterChunk.replace(/^[._\-\s]+/g, '');
    const afterHasContent = afterTrimmed.length > 0;

    if (!afterHasContent) {
      // Period at the end: also drop immediately preceding delimiter run
      out += beforeChunk.replace(/[._\-\s]+$/g, '');
      cur = text.length;
    } else if (!beforeHasContent) {
      // Period at the start: drop delimiter run right after period
      out += beforeChunk.replace(/^[._\-\s]+/g, '');
      const delimAfterMatch = /^[._\-\s]+/.exec(afterChunk);
      cur = end + (delimAfterMatch ? delimAfterMatch[0].length : 0);
    } else {
      // Period in the middle: keep delimiter run before period if present; otherwise keep trailing
      // delimiter (e.g. `gstapr26_final` -> `gst_final`), or insert fallbackSep when neither side has one.
      const hasDelimBefore = /[._\-\s]$/.test(beforeChunk);
      const delimAfterMatch = /^[._\-\s]+/.exec(afterChunk);
      out += beforeChunk;
      if (hasDelimBefore) {
        cur = end + (delimAfterMatch ? delimAfterMatch[0].length : 0);
      } else {
        if (!delimAfterMatch) {
          out += fallbackSep;
        }
        cur = end;
      }
    }
  }

  if (cur < text.length) {
    out += text.slice(cur);
  }
  return out.replace(/^[._\-\s]+|[._\-\s]+$/g, '');
}

export function splitCleanCamelCase(
  token: string,
  allowSingleLetterPrefix = false
): string[] {
  if (!/^[A-Za-z]+$/.test(token) || token.length < 6) {
    return [token];
  }
  // Never split pluralized uppercase acronyms like `PDFs`, `ITRs`, `PANs`
  if (/^[A-Z]{2,}s$/.test(token)) {
    return [token];
  }
  const pieces = token
    .replace(/([a-z])([A-Z])/g, '$1\0$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1\0$2')
    .split('\0')
    .filter(Boolean);

  if (pieces.length < 2) {
    return [token];
  }

  // Only split genuine multi-word camelCase / PascalCase (so erratic mixed-case like
  // `naMti`, `reTurn`, `iNVOICE`, `pAySlip` stays together as a single word and fixes cleanly).
  const isValidCamelPiece = (p: string): boolean => {
    if (p.length >= 3) return true;
    return CANONICAL_UPPER_ACRONYMS.has(p.toLowerCase());
  };
  if (pieces.every(isValidCamelPiece)) {
    return pieces;
  }

  // For semantic token extractors (like Smart Name), allow well-formed two-part
  // prefixes (`eInvoice`, `eTDS`, `MyStatement`) without splitting `naMti` or `reTurn`.
  if (allowSingleLetterPrefix && pieces.length === 2) {
    const [head, tail] = pieces;
    const tailIsAcronym = CANONICAL_UPPER_ACRONYMS.has(tail.toLowerCase());
    const tailIsLongPascal =
      head.length === 1
        ? /^[A-Z][a-z]{4,}$/.test(tail)
        : /^[A-Z][a-z]{5,}$/.test(tail);
    if (
      /^[a-z]{1,2}$/i.test(head) &&
      (tailIsAcronym || tailIsLongPascal)
    ) {
      return pieces;
    }
  }

  return [token];
}

function collapseDelimiterToken(
  rawDelim: string,
  separatorMode: OrigSeparatorMode
): string {
  if (separatorMode === 'space') return ' ';
  if (separatorMode === 'dash') return '-';
  if (separatorMode === 'underscore') return '_';

  // 'preserve': keep clean single separators, collapsing noisy runs like `---`, `___`, `   `
  if (/^\s+-\s+$/.test(rawDelim)) {
    return ' - ';
  }
  const noSpaces = rawDelim.replace(/\s+/g, '');
  if (!noSpaces) {
    return ' ';
  }
  if (/^_+$/.test(noSpaces)) return '_';
  if (/^-+$/.test(noSpaces)) return '-';
  if (/^\.+$/.test(noSpaces)) return '.';
  return noSpaces[0];
}

function tokenizeStemForFormatting(
  stem: string,
  separatorMode: OrigSeparatorMode
): StemToken[] {
  const trimmed = stem.replace(/^[._\-\s]+|[._\-\s]+$/g, '');
  if (!trimmed) return [];

  const periodMatches = extractAllPeriodsFromText(trimmed);
  const periodByStart = new Map<
    number,
    { end: number; parsed: ParsedPeriod; text: string }
  >();
  for (const match of periodMatches) {
    if (match.spans.length === 0) continue;
    const [start, end] = match.spans[0];
    if (!periodByStart.has(start)) {
      periodByStart.set(start, {
        end,
        parsed: match.parsed,
        text: trimmed.slice(start, end),
      });
    }
  }

  const tokens: StemToken[] = [];
  let buf = '';
  let i = 0;

  const flushWord = () => {
    if (!buf) return;
    const parts = splitCleanCamelCase(buf);
    for (let pIdx = 0; pIdx < parts.length; pIdx++) {
      if (pIdx > 0) {
        const camelJoiner =
          separatorMode === 'dash'
            ? '-'
            : separatorMode === 'underscore'
              ? '_'
              : ' ';
        tokens.push({ kind: 'sep', text: camelJoiner });
      }
      tokens.push({ kind: 'word', text: parts[pIdx] });
    }
    buf = '';
  };

  while (i < trimmed.length) {
    const periodHere = periodByStart.get(i);
    if (periodHere && periodHere.end > i) {
      flushWord();
      const gapSep =
        separatorMode === 'dash'
          ? '-'
          : separatorMode === 'underscore'
            ? '_'
            : ' ';
      if (tokens.length > 0 && tokens[tokens.length - 1].kind !== 'sep') {
        tokens.push({ kind: 'sep', text: gapSep });
      }
      tokens.push({
        kind: 'period',
        text: periodHere.text,
        parsed: periodHere.parsed,
      });
      i = periodHere.end;
      if (i < trimmed.length && !/[._\-\s]/.test(trimmed[i])) {
        tokens.push({ kind: 'sep', text: gapSep });
      }
      continue;
    }

    const ch = trimmed[i];
    const prev = i > 0 ? trimmed[i - 1] : '';
    const next = i + 1 < trimmed.length ? trimmed[i + 1] : '';
    const isNumericDot = ch === '.' && /\d/.test(prev) && /\d/.test(next);

    if (!isNumericDot && /[._\-\s]/.test(ch)) {
      flushWord();
      let j = i + 1;
      while (j < trimmed.length && !periodByStart.has(j)) {
        const c2 = trimmed[j];
        const p2 = trimmed[j - 1];
        const n2 = j + 1 < trimmed.length ? trimmed[j + 1] : '';
        if (c2 === '.' && /\d/.test(p2) && /\d/.test(n2)) break;
        if (!/[._\-\s]/.test(c2)) break;
        j += 1;
      }
      const collapsed = collapseDelimiterToken(
        trimmed.slice(i, j),
        separatorMode
      );
      if (collapsed) {
        if (
          tokens.length > 0 &&
          tokens[tokens.length - 1].kind === 'sep'
        ) {
          tokens[tokens.length - 1] = { kind: 'sep', text: collapsed };
        } else if (tokens.length > 0) {
          tokens.push({ kind: 'sep', text: collapsed });
        }
      }
      i = j;
      continue;
    }

    buf += ch;
    i += 1;
  }

  flushWord();
  while (tokens.length > 0 && tokens[tokens.length - 1].kind === 'sep') {
    tokens.pop();
  }
  return tokens;
}

function splitPunctuationEnvelope(word: string): {
  lead: string;
  core: string;
  trail: string;
} {
  const m = /^([^A-Za-z0-9]*)(.*?)([^A-Za-z0-9]*)$/.exec(word);
  if (!m) return { lead: '', core: word, trail: '' };
  return { lead: m[1], core: m[2], trail: m[3] };
}

function toTitleWord(core: string): string {
  if (!core) return '';
  if (/^\d+(?:st|nd|rd|th)$/i.test(core)) {
    return core.toLowerCase();
  }
  // Keep version tags like `v1.2`, `v2` cleanly formatted
  if (/^v\d+(?:\.\d+)*$/i.test(core)) {
    return `v${core.slice(1)}`;
  }
  const idx = core.search(/[A-Za-z]/);
  if (idx === -1) return core;
  return (
    core.slice(0, idx) +
    core[idx].toUpperCase() +
    core.slice(idx + 1).toLowerCase()
  );
}

export function formatSmartWord(
  core: string,
  wordIndex: number,
  wordCount: number,
  learnedAcronyms?: ReadonlySet<string>
): string {
  if (!core) return '';
  const lower = core.toLowerCase();

  // Preserve PAN (`AABCU9603R`) and 15-char GSTIN (`27AABCU9603R1ZM`)
  if (
    /^[a-z]{5}\d{4}[a-z]$/i.test(core) ||
    /^\d{2}[a-z]{5}\d{4}[a-z][a-z\d]z[a-z\d]$/i.test(core)
  ) {
    return core.toUpperCase();
  }

  // Preserve pluralized known acronyms (e.g., `PDFs`, `ITRs`, `PANs`, `IDs`)
  if (lower.length >= 3 && lower.endsWith('s')) {
    const baseLower = lower.slice(0, -1);
    if (
      CANONICAL_UPPER_ACRONYMS.has(baseLower) ||
      learnedAcronyms?.has(baseLower)
    ) {
      return `${baseLower.toUpperCase()}s`;
    }
  }

  if (CANONICAL_UPPER_ACRONYMS.has(lower) || learnedAcronyms?.has(lower)) {
    return core.toUpperCase();
  }

  // Consonant-only 3-5 letter initialisms (e.g., `CRM`, `SQL`, `HDFC`), excluding contractions
  if (
    /^[a-z]{3,5}$/.test(lower) &&
    !/[aeiouy]/.test(lower) &&
    !NON_ACRONYM_CONSONANT_WORDS.has(lower)
  ) {
    return core.toUpperCase();
  }

  // Ordinals (`1st`, `2nd`, `3rd`, `10th`) and version labels (`v1.2`)
  if (/^\d+(?:st|nd|rd|th)$/i.test(core)) {
    return lower;
  }
  if (/^v\d+(?:\.\d+)*$/i.test(core)) {
    return `v${core.slice(1)}`;
  }

  // Fiscal years (`FY26`, `FY2026`), quarters/halves (`Q1..Q4`, `H1..H2`), and short mixed codes (`B2B`, `GSTR1`)
  if (/^(?:fy\d{2,4}|[qh][1-4])$/i.test(core)) {
    return core.toUpperCase();
  }
  if (
    /^[a-z0-9]+$/i.test(core) &&
    /[a-z]/i.test(core) &&
    /\d/.test(core) &&
    core.length <= 6
  ) {
    return core.toUpperCase();
  }

  // Minor connectors stay lowercase in the middle of multi-word names
  if (
    wordCount > 2 &&
    wordIndex > 0 &&
    wordIndex < wordCount - 1 &&
    MINOR_TITLE_CONNECTORS.has(lower)
  ) {
    return lower;
  }

  return toTitleWord(core);
}

function formatPreservedPeriodToken(rawText: string): string {
  return rawText.replace(
    /(\d)(st|nd|rd|th)\b|([A-Za-z]+)/gi,
    (_full, dig?: string, ord?: string, word?: string) => {
      if (dig && ord) return `${dig}${ord.toLowerCase()}`;
      if (!word) return '';
      const low = word.toLowerCase();
      if (/^(?:fy|ay|q[1-4]|h[12]|f|a|y)$/.test(low)) return low.toUpperCase();
      if (low === 'to') return 'to';
      return low[0].toUpperCase() + low.slice(1);
    }
  );
}

/**
 * Cleanly formats an original filename stem according to the Schema `orig` block
 * options, fixing erratic casing (e.g. `naMti-reTurn` -> `Namti-Return`) and noisy
 * separators while preserving acronyms, alphanumeric codes, numeric versions, and
 * cohesive period spans.
 */
export function formatOriginalFileName(
  rawStem: string,
  options: FormatOrigOptions = {}
): string {
  const format: OrigFormatMode = options.format ?? 'raw';
  const separator: OrigSeparatorMode = options.separator ?? 'preserve';
  const periodStyle: OrigPeriodStyle = options.periodStyle ?? 'preserve';
  const stripPeriod = Boolean(options.stripPeriod);

  let workingStem = rawStem;
  if (stripPeriod) {
    const extracted = extractPeriodForSchema(
      rawStem,
      periodStyle === 'preserve' ? 'dash' : periodStyle
    );
    if (extracted && extracted.fileSpans.length > 0) {
      const midSep =
        separator === 'dash'
          ? '-'
          : separator === 'underscore'
            ? '_'
            : ' ';
      workingStem = stripPeriodSpansCleanly(
        rawStem,
        extracted.fileSpans,
        midSep
      );
    }
  }

  if (format === 'raw' && separator === 'preserve') {
    return workingStem;
  }

  const tokens = tokenizeStemForFormatting(workingStem, separator);
  if (tokens.length === 0) {
    return workingStem.trim();
  }

  if (format === 'raw') {
    return tokens.map((t) => t.text).join('');
  }

  let totalSegments = 0;
  for (const tok of tokens) {
    if (tok.kind === 'word' || tok.kind === 'period') totalSegments += 1;
  }

  let segOrdinal = 0;
  return tokens
    .map((tok) => {
      if (tok.kind === 'sep') return tok.text;
      const currentOrdinal = segOrdinal;
      segOrdinal += 1;
      if (tok.kind === 'period') {
        const formattedPeriod =
          periodStyle === 'preserve'
            ? formatPreservedPeriodToken(tok.text)
            : formatParsedPeriod(tok.parsed, periodStyle);
        if (format === 'lower') return formattedPeriod.toLowerCase();
        if (format === 'upper') return formattedPeriod.toUpperCase();
        return formattedPeriod;
      }
      const { lead, core, trail } = splitPunctuationEnvelope(tok.text);
      if (!core) return tok.text;

      let formattedCore: string;
      switch (format) {
        case 'lower':
          formattedCore = core.toLowerCase();
          break;
        case 'upper':
          formattedCore = core.toUpperCase();
          break;
        case 'sentence':
          formattedCore =
            currentOrdinal === 0 ? toTitleWord(core) : core.toLowerCase();
          break;
        case 'title':
          formattedCore = toTitleWord(core);
          break;
        case 'smart':
        default:
          formattedCore = formatSmartWord(
            core,
            currentOrdinal,
            totalSegments,
            options.learnedAcronyms
          );
          break;
      }
      return `${lead}${formattedCore}${trail}`;
    })
    .join('');
}
