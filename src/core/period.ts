import type { PeriodFormatStyle } from './types';

export const SHORT_MONTHS = [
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

export const MONTH_INDEX_BY_NAME: Record<string, number> = {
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

export const MONTH_ALT =
  'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';

export const FORM_CLAUSE_QUALIFIERS = new Set([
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

const GLUED_FY_VERB_STUBS = new Set([
  'verify',
  'certify',
  'modify',
  'notify',
  'specify',
  'qualify',
  'classify',
  'simplify',
  'ratify',
  'rectify',
  'justify',
  'satisfy',
  'identify',
  'magnify',
  'clarify',
  'amplify',
  'testify',
  'unify',
  'fortify',
  'pacify',
  'falsify',
  'defy',
  'stuffy',
  'fluffy',
  'puffy',
  'goofy',
  'beefy',
  'leafy',
  'comfy',
]);

const SAFE_GLUED_DOC_STEMS_RE =
  /(?:gst|gstr|tax|itr|tds|tcs|inv(?:oice)?|returns?|stmt|statements?|recon|brs|bills?|challans?|ledgers?|audits?|reports?|bal(?:ance)?|summary|sales|purchase|filing|forms?|receipts?|rcpt|vouchers?|vch|(?<![a-z])(?:po|so)|salary|payroll|fees|rent|emi|loans?|bank|card|acct|accounts?|doc|docs)$/i;

const UNAMBIGUOUS_GLUED_SHORT_MONTHS = new Set([
  'apr',
  'feb',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
]);

const GLUED_ALPHA_END_COLLISIONS = /(?:codec|ivanov)$/i;

export type PeriodRenderStyle = PeriodFormatStyle | 'routing';

export type ParsedPeriod =
  | {
      kind: 'month-range';
      m1: number;
      m2: number;
      yy1: string | null;
      yy2: string;
    }
  | {
      kind: 'month-year';
      month: number;
      yy: string;
    }
  | {
      kind: 'quarter';
      quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
      tag?: 'FY' | 'AY';
      yy1?: string;
      yy2?: string;
    }
  | {
      kind: 'half-year';
      half: 'H1' | 'H2';
      tag?: 'FY' | 'AY';
      yy1: string;
      yy2?: string;
    }
  | {
      kind: 'fy-range';
      tag: 'FY' | 'AY';
      yy1: string;
      yy2: string;
    }
  | {
      kind: 'fy-single';
      tag: 'FY' | 'AY';
      yy: string;
    }
  | {
      kind: 'month-only';
      month: number;
    }
  | {
      kind: 'year-only';
      year: string;
    };

export interface ExtractedPeriod {
  token: string;
  spans: Array<[number, number]>;
  parsed: ParsedPeriod;
}

export function formatShortMonthYear(
  month1Based: number,
  yearStr: string
): string {
  const shortMon = SHORT_MONTHS[month1Based - 1] ?? 'Jan';
  const cleanYear = yearStr.length === 4 ? yearStr.slice(2) : yearStr;
  return `${shortMon}${cleanYear}`;
}

function parseFyRangePair(
  rawY1: string,
  rawY2: string
): { yy1: string; yy2: string } | null {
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
  return {
    yy1: String(fullY1).slice(2),
    yy2: String(fullY2).slice(2),
  };
}

export function formatFyRangeToken(
  tag: string,
  rawY1: string,
  rawY2: string
): string | null {
  const pair = parseFyRangePair(rawY1, rawY2);
  if (!pair) return null;
  return `${tag}${pair.yy1}-${pair.yy2}`;
}

/**
 * Formats a parsed period into a display token using either routing's compact
 * conventions or one of the user-selectable schema `PeriodFormatStyle` presets.
 */
export function formatParsedPeriod(
  parsed: ParsedPeriod,
  style: PeriodRenderStyle = 'dash'
): string {
  switch (parsed.kind) {
    case 'month-year': {
      const shortMon = SHORT_MONTHS[parsed.month - 1] ?? 'Jan';
      if (style === 'routing' || style === 'compact') {
        return `${shortMon}${parsed.yy}`;
      }
      if (style === 'apostrophe') {
        return `${shortMon}'${parsed.yy}`;
      }
      return `${shortMon}-${parsed.yy}`;
    }
    case 'month-range': {
      const s1 = SHORT_MONTHS[parsed.m1 - 1] ?? 'Jan';
      const s2 = SHORT_MONTHS[parsed.m2 - 1] ?? 'Jan';
      const hasDiffYr1 = Boolean(parsed.yy1 && parsed.yy1 !== parsed.yy2);
      if (style === 'routing' || style === 'compact') {
        return hasDiffYr1
          ? `${s1}${parsed.yy1}-${s2}${parsed.yy2}`
          : `${s1}-${s2}${parsed.yy2}`;
      }
      if (style === 'apostrophe') {
        return hasDiffYr1
          ? `${s1}'${parsed.yy1}-${s2}'${parsed.yy2}`
          : `${s1}-${s2}'${parsed.yy2}`;
      }
      return hasDiffYr1
        ? `${s1}-${parsed.yy1}-${s2}-${parsed.yy2}`
        : `${s1}-${s2}-${parsed.yy2}`;
    }
    case 'quarter': {
      const { quarter, tag, yy1, yy2 } = parsed;
      if (style === 'routing') {
        const yr = yy1 && yy2 ? `FY${yy1}-${yy2}` : yy1 ?? '';
        return yr ? `${quarter}-${yr}` : quarter;
      }
      if (!yy1) return quarter;
      const effectiveTag = tag ?? (yy2 ? 'FY' : undefined);
      if (yy2) {
        const fyPart =
          style === 'spaced-fy'
            ? `${effectiveTag} ${yy1}-${yy2}`
            : `${effectiveTag}${yy1}-${yy2}`;
        return `${quarter}-${fyPart}`;
      }
      if (effectiveTag) {
        return style === 'spaced-fy'
          ? `${quarter}-${effectiveTag} ${yy1}`
          : `${quarter}-${effectiveTag}${yy1}`;
      }
      return `${quarter}-${yy1}`;
    }
    case 'half-year': {
      const { half, tag, yy1, yy2 } = parsed;
      if (style === 'routing') {
        const yr = yy2 ? `FY${yy1}-${yy2}` : yy1;
        return `${half}-${yr}`;
      }
      const effectiveTag = tag ?? (yy2 ? 'FY' : undefined);
      if (yy2) {
        const fyPart =
          style === 'spaced-fy'
            ? `${effectiveTag} ${yy1}-${yy2}`
            : `${effectiveTag}${yy1}-${yy2}`;
        return `${half}-${fyPart}`;
      }
      if (effectiveTag) {
        return style === 'spaced-fy'
          ? `${half}-${effectiveTag} ${yy1}`
          : `${half}-${effectiveTag}${yy1}`;
      }
      return `${half}-${yy1}`;
    }
    case 'fy-range': {
      if (style === 'spaced-fy') {
        return `${parsed.tag} ${parsed.yy1}-${parsed.yy2}`;
      }
      return `${parsed.tag}${parsed.yy1}-${parsed.yy2}`;
    }
    case 'fy-single': {
      if (style === 'spaced-fy') {
        return `${parsed.tag} ${parsed.yy}`;
      }
      return `${parsed.tag}${parsed.yy}`;
    }
    case 'month-only':
      return SHORT_MONTHS[parsed.month - 1] ?? 'Jan';
    case 'year-only':
      return parsed.year;
  }
}

function isValidPeriodBoundary(text: string, endIdx: number): boolean {
  if (endIdx >= text.length) return true;
  const nextCh = text[endIdx];
  if (/[^a-z0-9]/i.test(nextCh)) return true;
  const prevCh = text[endIdx - 1] ?? '';
  // Allow CamelCase word boundary after trailing digits (e.g. "Jan-Mar26Budget", "gstr1apr26Final"),
  // while rejecting lowercase unit/ordinal tails (e.g. "15-May-26pcs", "May_26th").
  return /\d/.test(prevCh) && /[A-Z]/.test(nextCh);
}

export function extractPeriodFromText(text: string): ExtractedPeriod | null {
  if (!text) return null;

  // 1. Month range + Year (e.g. "Apr-Jun 2026", "Jan_to_Mar26", "Apr26-Mar27")
  const rangeRe = new RegExp(
    `(?<![a-z])(${MONTH_ALT})(?:[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d))?(?:[-_.\\s]+to[-_.\\s]+|[-_.\\s/]+)(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const rangeM of text.matchAll(rangeRe)) {
    if (rangeM.index === undefined) continue;
    if (!isValidPeriodBoundary(text, rangeM.index + rangeM[0].length)) continue;
    const m1 = MONTH_INDEX_BY_NAME[rangeM[1].toLowerCase()];
    const m2 = MONTH_INDEX_BY_NAME[rangeM[3].toLowerCase()];
    if (m1 && m2) {
      const yy2 = rangeM[4].length === 4 ? rangeM[4].slice(2) : rangeM[4];
      const yy1 = rangeM[2]
        ? rangeM[2].length === 4
          ? rangeM[2].slice(2)
          : rangeM[2]
        : null;
      const parsed: ParsedPeriod = { kind: 'month-range', m1, m2, yy1, yy2 };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[rangeM.index, rangeM.index + rangeM[0].length]],
        parsed,
      };
    }
  }

  // 2. DD + Mon + Year (e.g. "15-May-2026", "15th May 26", "15May26")
  const dmyNameRe = new RegExp(
    `(?<![a-z\\d])(\\d{1,2})(?:st|nd|rd|th)?[-_.\\s]*(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const dmyNameM of text.matchAll(dmyNameRe)) {
    if (dmyNameM.index === undefined) continue;
    if (!isValidPeriodBoundary(text, dmyNameM.index + dmyNameM[0].length)) continue;
    const prefix = text.slice(0, dmyNameM.index);
    const beforeDmy = prefix.match(/([a-z]+)[-_.\s]+$/i);
    const prevWordIsFormQualifier =
      beforeDmy !== null &&
      FORM_CLAUSE_QUALIFIERS.has(beforeDmy[1].toLowerCase());
    const beforeFyRange = prefix.match(
      /(?:^|[^a-z0-9])(?:(?:F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?((?:19|20)\d{2}|\d{2})[-_/\s]+$/i
    );
    const isTailOfFyRange =
      beforeFyRange !== null &&
      parseFyRangePair(beforeFyRange[1], dmyNameM[1]) !== null;
    const day = Number.parseInt(dmyNameM[1], 10);
    const mon = MONTH_INDEX_BY_NAME[dmyNameM[2].toLowerCase()];
    if (
      !prevWordIsFormQualifier &&
      !isTailOfFyRange &&
      mon &&
      day >= 1 &&
      day <= 31
    ) {
      const yy = dmyNameM[3].length === 4 ? dmyNameM[3].slice(2) : dmyNameM[3];
      const parsed: ParsedPeriod = { kind: 'month-year', month: mon, yy };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[dmyNameM.index, dmyNameM.index + dmyNameM[0].length]],
        parsed,
      };
    }
  }

  // 2b. Mon + DD + Year (e.g. "May 18, 2026", "May-18th-2026")
  const mdyNameRe = new RegExp(
    `(?<![a-z])(${MONTH_ALT})[-_.\\s]+(\\d{1,2})(?:st|nd|rd|th)?[-_.,\\s']+(19\\d{2}|20\\d{2}|[1-3]\\d)(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const mdyNameM of text.matchAll(mdyNameRe)) {
    if (mdyNameM.index === undefined) continue;
    if (!isValidPeriodBoundary(text, mdyNameM.index + mdyNameM[0].length)) continue;
    const day = Number.parseInt(mdyNameM[2], 10);
    const mon = MONTH_INDEX_BY_NAME[mdyNameM[1].toLowerCase()];
    if (mon && day >= 1 && day <= 31) {
      const yy = mdyNameM[3].length === 4 ? mdyNameM[3].slice(2) : mdyNameM[3];
      const parsed: ParsedPeriod = { kind: 'month-year', month: mon, yy };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[mdyNameM.index, mdyNameM.index + mdyNameM[0].length]],
        parsed,
      };
    }
  }

  // 3. Year + Mon (+ optional Day) (e.g. "2026-May", "2026_May", "2026-May-18")
  // Evaluated before Mon+Year so "2026-May-18" does not misparse "May-18" as May 2018.
  const yearMonDayRe = new RegExp(
    `(?<!\\d)(19\\d{2}|20\\d{2})[-_.\\s]*(${MONTH_ALT})(?:[-_.\\s]+(\\d{1,2})(?:st|nd|rd|th)?)?(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const yearMonDayM of text.matchAll(yearMonDayRe)) {
    if (yearMonDayM.index === undefined) continue;
    const mon = MONTH_INDEX_BY_NAME[yearMonDayM[2].toLowerCase()];
    if (mon) {
      const dayNum = yearMonDayM[3] ? Number.parseInt(yearMonDayM[3], 10) : null;
      const validDay = dayNum !== null && dayNum >= 1 && dayNum <= 31;
      const spanEnd =
        validDay || !yearMonDayM[3]
          ? yearMonDayM.index + yearMonDayM[0].length
          : text.indexOf(yearMonDayM[2], yearMonDayM.index + yearMonDayM[1].length) +
            yearMonDayM[2].length;
      if (!isValidPeriodBoundary(text, spanEnd)) continue;
      const yy = yearMonDayM[1].slice(2);
      const parsed: ParsedPeriod = { kind: 'month-year', month: mon, yy };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[yearMonDayM.index, spanEnd]],
        parsed,
      };
    }
  }

  // 4. Mon + Year (e.g. "May26", "May-2026", "May_26", "May 2026", "May'26")
  // Reject lowercase ordinal/unit tails like "May_26th", "Jan_21st", "Mar_20pcs".
  const monYearRe = new RegExp(
    `(?<![a-z])(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const monYearM of text.matchAll(monYearRe)) {
    if (monYearM.index === undefined) continue;
    if (!isValidPeriodBoundary(text, monYearM.index + monYearM[0].length)) continue;
    const mon = MONTH_INDEX_BY_NAME[monYearM[1].toLowerCase()];
    if (mon) {
      const yy = monYearM[2].length === 4 ? monYearM[2].slice(2) : monYearM[2];
      const parsed: ParsedPeriod = { kind: 'month-year', month: mon, yy };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[monYearM.index, monYearM.index + monYearM[0].length]],
        parsed,
      };
    }
  }

  // 5. Quarter + optional FY/Year/Range (e.g. "Q4_FY26", "Q1-2026", "Q4_FY25-26", "Q4")
  const quarterRe =
    /(?<![a-z0-9])(Q[1-4])(?:[-_.\s]*(?:(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?(?:(19\d{2}|20\d{2}|[1-3]\d)(?:[-_/]((?:19|20)?\d{2}))?)?)?(?![a-z0-9])/i;
  const qM = quarterRe.exec(text);
  if (qM) {
    const q = qM[1].toUpperCase() as 'Q1' | 'Q2' | 'Q3' | 'Q4';
    const rawTag = qM[2]
      ? (qM[2].toUpperCase().replace(/[^A-Z]/g, '') as 'FY' | 'AY')
      : undefined;
    const validRange =
      qM[3] && qM[4] ? parseFyRangePair(qM[3], qM[4]) : null;
    if (qM[3] && qM[4] && !validRange) {
      // Do not consume non-consecutive trailing digits (e.g. `Q1_2026_01`) into range/span
      const singleQRe =
        /^(?<![a-z0-9])(Q[1-4])(?:[-_.\s]*(?:(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?(19\d{2}|20\d{2}|[1-3]\d))?/i;
      const sqM = singleQRe.exec(text.slice(qM.index));
      const yr1 = qM[3].length === 4 ? qM[3].slice(2) : qM[3];
      const parsed: ParsedPeriod = {
        kind: 'quarter',
        quarter: q,
        tag: rawTag,
        yy1: yr1,
      };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[qM.index, qM.index + (sqM ? sqM[0].length : qM[0].length)]],
        parsed,
      };
    }
    const yr1 = validRange
      ? validRange.yy1
      : qM[3]
        ? qM[3].length === 4
          ? qM[3].slice(2)
          : qM[3]
        : undefined;
    const yr2 = validRange ? validRange.yy2 : undefined;
    const parsed: ParsedPeriod = {
      kind: 'quarter',
      quarter: q,
      tag: rawTag,
      yy1: yr1,
      yy2: yr2,
    };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[qM.index, qM.index + qM[0].length]],
      parsed,
    };
  }

  // 5b. Half-Year + FY/Year (e.g. "H1_FY26", "H2-2026", "H1_FY25-26")
  const halfYearRe =
    /(?<![a-z0-9])(H[12])[-_.\s]*(?:(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?(19\d{2}|20\d{2}|[1-3]\d)(?:[-_/]((?:19|20)?\d{2}))?(?![a-z0-9])/i;
  const hM = halfYearRe.exec(text);
  if (hM) {
    const h = hM[1].toUpperCase() as 'H1' | 'H2';
    const rawTag = hM[2]
      ? (hM[2].toUpperCase().replace(/[^A-Z]/g, '') as 'FY' | 'AY')
      : undefined;
    const validRange = hM[4] ? parseFyRangePair(hM[3], hM[4]) : null;
    if (hM[4] && !validRange) {
      const singleHRe =
        /^(H[12])[-_.\s]*(?:(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*)?(19\d{2}|20\d{2}|[1-3]\d)/i;
      const shM = singleHRe.exec(text.slice(hM.index));
      const yr1 = hM[3].length === 4 ? hM[3].slice(2) : hM[3];
      const parsed: ParsedPeriod = {
        kind: 'half-year',
        half: h,
        tag: rawTag,
        yy1: yr1,
      };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[hM.index, hM.index + (shM ? shM[0].length : hM[0].length)]],
        parsed,
      };
    }
    const yr1 = validRange
      ? validRange.yy1
      : hM[3].length === 4
        ? hM[3].slice(2)
        : hM[3];
    const yr2 = validRange ? validRange.yy2 : undefined;
    const parsed: ParsedPeriod = {
      kind: 'half-year',
      half: h,
      tag: rawTag,
      yy1: yr1,
      yy2: yr2,
    };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[hM.index, hM.index + hM[0].length]],
      parsed,
    };
  }

  // 6. Numeric full dates: ISO, DMY, MDY, short DMY (`18-05-26`), YYYYMMDD, DDMMYYYY
  const numericMonthYear = (
    monthNum: number,
    yearStr: string,
    index: number,
    length: number
  ): ExtractedPeriod => {
    const yy = yearStr.length === 4 ? yearStr.slice(2) : yearStr;
    const parsed: ParsedPeriod = {
      kind: 'month-year',
      month: monthNum,
      yy,
    };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[index, index + length]],
      parsed,
    };
  };

  const ymdDashRe =
    /(?<!\d)(19\d{2}|20\d{2})[-_.](0?[1-9]|1[0-2])[-_.](0?[1-9]|[12]\d|3[01])(?!\d)/;
  const ymdDashM = ymdDashRe.exec(text);
  if (ymdDashM) {
    return numericMonthYear(
      Number.parseInt(ymdDashM[2], 10),
      ymdDashM[1],
      ymdDashM.index,
      ymdDashM[0].length
    );
  }

  const dmyDashRe =
    /(?<!\d)(0?[1-9]|[12]\d|3[01])[-_.](0?[1-9]|1[0-2])[-_.](19\d{2}|20\d{2})(?!\d)/;
  const dmyDashM = dmyDashRe.exec(text);
  if (dmyDashM) {
    return numericMonthYear(
      Number.parseInt(dmyDashM[2], 10),
      dmyDashM[3],
      dmyDashM.index,
      dmyDashM[0].length
    );
  }

  const mdyDashRe =
    /(?<!\d)(0?[1-9]|1[0-2])[-_.](1[3-9]|2\d|3[01])[-_.](19\d{2}|20\d{2})(?!\d)/;
  const mdyDashM = mdyDashRe.exec(text);
  if (mdyDashM) {
    return numericMonthYear(
      Number.parseInt(mdyDashM[1], 10),
      mdyDashM[3],
      mdyDashM.index,
      mdyDashM[0].length
    );
  }

  const dmyShortRe =
    /(?<!\d[-_.])(?<![a-z0-9.])(0?[1-9]|[12]\d|3[01])([-_.])(0?[1-9]|1[0-2])\2(1[5-9]|[23]\d)(?![.\da-z])/i;
  const dmyShortM = dmyShortRe.exec(text);
  if (dmyShortM) {
    return numericMonthYear(
      Number.parseInt(dmyShortM[3], 10),
      dmyShortM[4],
      dmyShortM.index,
      dmyShortM[0].length
    );
  }

  const mdyShortRe =
    /(?<!\d[-_.])(?<![a-z0-9.])(0?[1-9]|1[0-2])([-_.])(1[3-9]|2\d|3[01])\2(1[5-9]|[23]\d)(?![.\da-z])/i;
  const mdyShortM = mdyShortRe.exec(text);
  if (mdyShortM) {
    return numericMonthYear(
      Number.parseInt(mdyShortM[1], 10),
      mdyShortM[4],
      mdyShortM.index,
      mdyShortM[0].length
    );
  }

  const ymdCompactRe =
    /(?<!\d)(199\d|20[0-3]\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/;
  const ymdCompactM = ymdCompactRe.exec(text);
  if (ymdCompactM) {
    return numericMonthYear(
      Number.parseInt(ymdCompactM[2], 10),
      ymdCompactM[1],
      ymdCompactM.index,
      ymdCompactM[0].length
    );
  }

  const dmyCompactRe =
    /(?<!\d)(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(199\d|20[0-3]\d)(?!\d)/;
  const dmyCompactM = dmyCompactRe.exec(text);
  if (dmyCompactM) {
    return numericMonthYear(
      Number.parseInt(dmyCompactM[2], 10),
      dmyCompactM[3],
      dmyCompactM.index,
      dmyCompactM[0].length
    );
  }

  // 7. Numeric Month+Year (e.g. "2026-05", "05-2026", "052026", "202605")
  const ymDashRe = /(?<!\d)(19\d{2}|20\d{2})[-_.](0[1-9]|1[0-2])(?!\d)/;
  const ymDashM = ymDashRe.exec(text);
  if (ymDashM) {
    return numericMonthYear(
      Number.parseInt(ymDashM[2], 10),
      ymDashM[1],
      ymDashM.index,
      ymDashM[0].length
    );
  }

  const myDashRe = /(?<!\d)(0[1-9]|1[0-2])[-_.](19\d{2}|20\d{2})(?!\d)/;
  const myDashM = myDashRe.exec(text);
  if (myDashM) {
    return numericMonthYear(
      Number.parseInt(myDashM[1], 10),
      myDashM[2],
      myDashM.index,
      myDashM[0].length
    );
  }

  const myCompactRe = /(?<!\d)(0[1-9]|1[0-2])(199\d|20[0-3]\d)(?!\d)/;
  const myCompactM = myCompactRe.exec(text);
  if (myCompactM) {
    return numericMonthYear(
      Number.parseInt(myCompactM[1], 10),
      myCompactM[2],
      myCompactM.index,
      myCompactM[0].length
    );
  }

  const ymCompactRe = /(?<!\d)(199\d|20[0-3]\d)(0[1-9]|1[0-2])(?!\d)/;
  const ymCompactM = ymCompactRe.exec(text);
  if (ymCompactM) {
    return numericMonthYear(
      Number.parseInt(ymCompactM[2], 10),
      ymCompactM[1],
      ymCompactM.index,
      ymCompactM[0].length
    );
  }

  // 8. Explicit Fiscal/Assessment Year (e.g. "FY25-26", "F.Y. 2025-26", "AY26-27", "FY26")
  const fyRangeRe =
    /(?<![a-z0-9])(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*(?:((?:19|20)?\d{2})[-_\s/]+((?:19|20)?\d{2})|(19\d{2}|20\d{2}|[1-3]\d))(?![a-z0-9])/gi;
  for (const fyM of text.matchAll(fyRangeRe)) {
    if (fyM.index === undefined) continue;
    const tag = fyM[1].toUpperCase().replace(/[^A-Z]/g, '') as 'FY' | 'AY';
    if (fyM[2] && fyM[3]) {
      const pair = parseFyRangePair(fyM[2], fyM[3]);
      if (pair) {
        const parsed: ParsedPeriod = {
          kind: 'fy-range',
          tag,
          yy1: pair.yy1,
          yy2: pair.yy2,
        };
        return {
          token: formatParsedPeriod(parsed, 'routing'),
          spans: [[fyM.index, fyM.index + fyM[0].length]],
          parsed,
        };
      }
      // Non-consecutive trailing number (e.g. "Return_FY26_01") -> extract single FY without consuming "_01"
      const singleFyRe =
        /^(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*(19\d{2}|20\d{2}|0[1-9]|[1-3]\d)/i;
      const sfM = singleFyRe.exec(text.slice(fyM.index));
      if (!sfM) continue;
      const rawYr = sfM[2];
      const yy = rawYr.length === 4 ? rawYr.slice(2) : rawYr.padStart(2, '0');
      const parsed: ParsedPeriod = { kind: 'fy-single', tag, yy };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[fyM.index, fyM.index + sfM[0].length]],
        parsed,
      };
    }
    const singleRaw = fyM[4]!;
    const yy = singleRaw.length === 4 ? singleRaw.slice(2) : singleRaw;
    const parsed: ParsedPeriod = { kind: 'fy-single', tag, yy };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[fyM.index, fyM.index + fyM[0].length]],
      parsed,
    };
  }

  // 9. Bare consecutive fiscal-year range (e.g. "26-27", "2025-26", "2025-2026") -> `FY26-27`
  const bareFyRangeRe =
    /(?<!\d[-_.])(?<![a-z0-9.])((?:19|20)\d{2}|1[5-9]|[23]\d)[-_\s/]+((?:19|20)?\d{2})(?![.\da-z])/g;
  for (const m of text.matchAll(bareFyRangeRe)) {
    const pair = parseFyRangePair(m[1], m[2]);
    if (pair && m.index !== undefined) {
      const parsed: ParsedPeriod = {
        kind: 'fy-range',
        tag: 'FY',
        yy1: pair.yy1,
        yy2: pair.yy2,
      };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[m.index, m.index + m[0].length]],
        parsed,
      };
    }
  }

  // 10. Glued unseparated period suffixes (e.g. "gstapr26", "gstr1fy25-26", "returnApr26",
  // "namtireturnmar26") while guarding against false positives on names like "Kumar26" or "Arjun26".
  const gluedRangeRe = new RegExp(
    `(?<=[a-z])(${MONTH_ALT})(?:[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d))?(?:[-_.\\s]+to[-_.\\s]+|[-_.\\s/]+)(${MONTH_ALT})[-_.\\s']*(19\\d{2}|20\\d{2}|[1-3]\\d)(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const m of text.matchAll(gluedRangeRe)) {
    if (m.index === undefined) continue;
    if (!isValidPeriodBoundary(text, m.index + m[0].length)) continue;
    const prefix = text.slice(0, m.index);
    const mon1Raw = m[1];
    const mon1Low = mon1Raw.toLowerCase();
    const m1 = MONTH_INDEX_BY_NAME[mon1Low];
    const m2 = MONTH_INDEX_BY_NAME[m[3].toLowerCase()];
    if (!m1 || !m2 || !/[a-z]{2}$/i.test(prefix)) continue;
    const prefixWordM = /[a-z0-9]+$/i.exec(prefix);
    const prefixLen = prefixWordM?.[0].length ?? 0;
    const isCamel = /^[A-Z]/.test(mon1Raw);
    const isSafe =
      isCamel ||
      SAFE_GLUED_DOC_STEMS_RE.test(prefix) ||
      ((UNAMBIGUOUS_GLUED_SHORT_MONTHS.has(mon1Low) || mon1Raw.length >= 4) &&
        prefixLen >= 3);
    if (!isSafe) continue;
    const yy2 = m[4].length === 4 ? m[4].slice(2) : m[4];
    const yy1 = m[2]
      ? m[2].length === 4
        ? m[2].slice(2)
        : m[2]
      : null;
    const parsed: ParsedPeriod = { kind: 'month-range', m1, m2, yy1, yy2 };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[m.index, m.index + m[0].length]],
      parsed,
    };
  }

  const gluedMonYearRe = new RegExp(
    `(?<=[a-z])(${MONTH_ALT})(?:[-_.\\s']*)(19\\d{2}|20\\d{2}|[1-3]\\d)(?=$|[^a-z0-9]|(?<=\\d)[a-zA-Z])`,
    'gi'
  );
  for (const m of text.matchAll(gluedMonYearRe)) {
    if (m.index === undefined) continue;
    if (!isValidPeriodBoundary(text, m.index + m[0].length)) continue;
    const prefix = text.slice(0, m.index);
    const monRaw = m[1];
    const monLow = monRaw.toLowerCase();
    const yrRaw = m[2];
    const mon = MONTH_INDEX_BY_NAME[monLow];
    if (!mon || !/[a-z]{2}$/i.test(prefix)) continue;

    const prefixAlphaM = /[a-z]+$/i.exec(prefix);
    const fullLeadingAlpha = `${prefixAlphaM?.[0] ?? ''}${monLow}`;
    if (GLUED_ALPHA_END_COLLISIONS.test(fullLeadingAlpha)) continue;

    const prefixWordM = /[a-z0-9]+$/i.exec(prefix);
    const prefixLen = prefixWordM?.[0].length ?? 0;
    const isCamel = /^[A-Z]/.test(monRaw);
    const isFullMonth = monRaw.length >= 4 && monLow !== 'sept';
    const isSafeShort = UNAMBIGUOUS_GLUED_SHORT_MONTHS.has(monLow);
    const hasDocPrefix = SAFE_GLUED_DOC_STEMS_RE.test(prefix);

    const isSafe =
      isCamel ||
      hasDocPrefix ||
      ((isSafeShort || isFullMonth) && prefixLen >= 3);
    if (!isSafe) continue;

    const yy = yrRaw.length === 4 ? yrRaw.slice(2) : yrRaw;
    const parsed: ParsedPeriod = { kind: 'month-year', month: mon, yy };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[m.index, m.index + m[0].length]],
      parsed,
    };
  }

  const gluedFyRe =
    /(?<=[a-z0-9])(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*(?:((?:19|20)?\d{2})[-_\s/]+((?:19|20)?\d{2})|(19\d{2}|20\d{2}|[1-3]\d))(?=$|[^a-z0-9]|(?<=\d)[a-zA-Z])/gi;
  for (const m of text.matchAll(gluedFyRe)) {
    if (m.index === undefined) continue;
    const prefix = text.slice(0, m.index);
    const rawTag = m[1];
    const tag = rawTag.toUpperCase().replace(/[^A-Z]/g, '') as 'FY' | 'AY';
    const prevAlphaM = /[a-z]+$/i.exec(prefix);
    const combinedAlpha = `${prevAlphaM?.[0] ?? ''}${tag}`.toLowerCase();
    if (!/[A-Z]/.test(rawTag)) {
      let isVerbEnd = false;
      for (const verb of GLUED_FY_VERB_STUBS) {
        if (combinedAlpha.endsWith(verb)) {
          isVerbEnd = true;
          break;
        }
      }
      if (isVerbEnd) continue;
    }

    const precededByDigit = /\d$/.test(prefix);
    const isCamelTag = /^[FA]/.test(rawTag);
    const hasDocPrefix = SAFE_GLUED_DOC_STEMS_RE.test(prefix);
    // Guard against matching inside ordinary words like "shopify25-26", "holiday25-26", "pay25-26"
    if (!precededByDigit && !isCamelTag && !hasDocPrefix) {
      continue;
    }

    if (m[2] && m[3]) {
      const pair = parseFyRangePair(m[2], m[3]);
      if (pair) {
        if (!isValidPeriodBoundary(text, m.index + m[0].length)) continue;
        const parsed: ParsedPeriod = {
          kind: 'fy-range',
          tag,
          yy1: pair.yy1,
          yy2: pair.yy2,
        };
        return {
          token: formatParsedPeriod(parsed, 'routing'),
          spans: [[m.index, m.index + m[0].length]],
          parsed,
        };
      }
      // Fallback for non-range trailing digits (e.g. "gstfy26_01" -> "FY26")
      const singleGluedFyRe =
        /^(F\.?\s*Y\.?|A\.?\s*Y\.?)[-_.\s]*(19\d{2}|20\d{2}|0[1-9]|[1-3]\d)/i;
      const sgM = singleGluedFyRe.exec(text.slice(m.index));
      if (!sgM) continue;
      if (!isValidPeriodBoundary(text, m.index + sgM[0].length)) continue;
      const rawYr = sgM[2];
      const yy = rawYr.length === 4 ? rawYr.slice(2) : rawYr.padStart(2, '0');
      const parsed: ParsedPeriod = { kind: 'fy-single', tag, yy };
      return {
        token: formatParsedPeriod(parsed, 'routing'),
        spans: [[m.index, m.index + sgM[0].length]],
        parsed,
      };
    }

    if (!isValidPeriodBoundary(text, m.index + m[0].length)) continue;
    const singleRaw = m[4]!;
    const yy = singleRaw.length === 4 ? singleRaw.slice(2) : singleRaw;
    const parsed: ParsedPeriod = { kind: 'fy-single', tag, yy };
    return {
      token: formatParsedPeriod(parsed, 'routing'),
      spans: [[m.index, m.index + m[0].length]],
      parsed,
    };
  }

  return null;
}

/**
 * Finds every non-overlapping period match in `text` while preserving exact
 * character offsets relative to `text`.
 */
export function extractAllPeriodsFromText(text: string): ExtractedPeriod[] {
  if (!text) return [];
  const results: ExtractedPeriod[] = [];
  let masked = text;
  for (let i = 0; i < 8; i++) {
    const match = extractPeriodFromText(masked);
    if (!match || match.spans.length === 0) break;
    results.push(match);
    const chars = masked.split('');
    for (const [start, end] of match.spans) {
      for (let pos = start; pos < end && pos < chars.length; pos++) {
        chars[pos] = ' ';
      }
    }
    masked = chars.join('');
  }
  results.sort((a, b) => a.spans[0][0] - b.spans[0][0]);
  return results;
}

export function extractStandaloneMonth(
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

export function extractStandaloneYearMatch(
  text: string
): { year: string; span: [number, number] } | null {
  const m =
    /(?<![a-z0-9])(?:(?:FY|AY)[-_. \t]*)?(20[0-3]\d|199\d)(?![a-z0-9])/i.exec(
      text
    );
  if (m) {
    return { year: m[1], span: [m.index, m.index + m[0].length] };
  }
  const fyShort = /(?<![a-z0-9])(?:FY|AY)[-_. \t]*([1-3]\d)(?![a-z0-9])/i.exec(
    text
  );
  return fyShort
    ? { year: fyShort[1], span: [fyShort.index, fyShort.index + fyShort[0].length] }
    : null;
}

export function extractStandaloneYear(text: string): string | null {
  return extractStandaloneYearMatch(text)?.year ?? null;
}

export function extractPeriodFromWhereabouts(
  originalName: string,
  sourceDirs: string[] = [],
  style: PeriodRenderStyle = 'routing'
): {
  period: string;
  parsed: ParsedPeriod;
  fileSpans: Array<[number, number]>;
  source: 'filename' | 'folder';
} | null {
  const directFile = extractPeriodFromText(originalName);
  if (directFile) {
    return {
      period: formatParsedPeriod(directFile.parsed, style),
      parsed: directFile.parsed,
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
        const parsed: ParsedPeriod = {
          kind: 'month-year',
          month: fileMonth.month,
          yy: dirYear.length === 4 ? dirYear.slice(2) : dirYear,
        };
        return {
          period: formatParsedPeriod(parsed, style),
          parsed,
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
        period: formatParsedPeriod(dirPeriod.parsed, style),
        parsed: dirPeriod.parsed,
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
        const parsed: ParsedPeriod = {
          kind: 'month-year',
          month: dirMon.month,
          yy: dirYear.length === 4 ? dirYear.slice(2) : dirYear,
        };
        return {
          period: formatParsedPeriod(parsed, style),
          parsed,
          fileSpans: [],
          source: 'folder',
        };
      }
    }
    const parsed: ParsedPeriod = { kind: 'month-only', month: dirMon.month };
    return {
      period: formatParsedPeriod(parsed, style),
      parsed,
      fileSpans: [],
      source: 'folder',
    };
  }

  if (fileMonth) {
    const parsed: ParsedPeriod = { kind: 'month-only', month: fileMonth.month };
    return {
      period: formatParsedPeriod(parsed, style),
      parsed,
      fileSpans: [fileMonth.span],
      source: 'filename',
    };
  }

  const fileYear = extractStandaloneYearMatch(originalName);
  if (fileYear) {
    const parsed: ParsedPeriod = { kind: 'year-only', year: fileYear.year };
    return {
      period: formatParsedPeriod(parsed, style),
      parsed,
      fileSpans: [fileYear.span],
      source: 'filename',
    };
  }

  return null;
}

/**
 * Extracts a filename period span for Schema `[Period]` blocks, preferring
 * structured period patterns (`Apr'26`, `FY 25-26`, `Q4_FY26`, etc.) and falling
 * back to standalone month/year tokens only when unambiguously delimited.
 */
export function extractPeriodForSchema(
  originalName: string,
  style: PeriodFormatStyle = 'dash'
): {
  period: string;
  parsed: ParsedPeriod;
  fileSpans: Array<[number, number]>;
} | null {
  const result = extractPeriodFromWhereabouts(originalName, [], style);
  if (!result) return null;
  return {
    period: result.period,
    parsed: result.parsed,
    fileSpans: result.fileSpans,
  };
}

export function stripSpansFromText(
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
