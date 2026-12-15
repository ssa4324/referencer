import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import type {
  ExcelPreviewSheet,
  ExplorerPreviewResult,
  PptxPreviewSlide,
  PreviewDetailMode,
} from '../src/core/types';

export const EXCEL_PREVIEW_EXTS = new Set(['.xlsx', '.xlsm', '.xls', '.xlsb', '.ods']);
export const WORD_PREVIEW_EXTS = new Set(['.docx']);
export const PPTX_PREVIEW_EXTS = new Set(['.pptx']);

const MAX_EXCEL_BYTES = 25 * 1024 * 1024;
const MAX_WORD_BYTES = 20 * 1024 * 1024;
const MAX_PPTX_BYTES = 30 * 1024 * 1024;

const MAX_EXCEL_SHEETS_FULL = 30;
const MAX_EXCEL_ROWS_FULL = 200;
const MAX_EXCEL_COLS_FULL = 50;
const MAX_PPTX_SLIDES_FULL = 50;

const MAX_EXCEL_SHEETS_FOCUSED = 3;
const MAX_EXCEL_ROWS_FOCUSED = 50;
const MAX_EXCEL_COLS_FOCUSED = 20;
const MAX_PPTX_SLIDES_FOCUSED = 5;
const MAX_WORD_BLOCKS_FOCUSED = 80;
const MAX_WORD_HTML_CHARS_FOCUSED = 48 * 1024;

const MAX_SLIDE_IMAGES = 4;
const MAX_SLIDE_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_WORD_FOCUSED_MEDIA_BYTES = 1.5 * 1024 * 1024;
const MAX_WORD_FOCUSED_XML_BLOCKS = 120;
const MIN_WORD_XML_TRIM_BYTES = 96 * 1024;

const MAX_PPTX_EXTRACTED_BYTES = 48 * 1024 * 1024;
const MAX_OFFICE_UNCOMPRESSED_BYTES = 80 * 1024 * 1024;

interface ZipCdEntry {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function normalizeZipPath(name: string): string {
  return name.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Fast native EOCD + Central Directory parser for standard ZIP32 archives.
 * Returns null for non-ZIP files, ZIP64 archives, or unsupported flags/methods so
 * callers can safely fall back to JSZip streaming validation.
 */
function parseZipCentralDirectory(buf: Buffer): ZipCdEntry[] | null {
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b) return null;
  const minOff = Math.max(0, buf.length - 65557);
  let eocdOff = -1;
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOff = i;
        break;
      }
    }
  }
  if (eocdOff === -1) return null;

  const diskNum = buf.readUInt16LE(eocdOff + 4);
  const cdDisk = buf.readUInt16LE(eocdOff + 6);
  const entryCount = buf.readUInt16LE(eocdOff + 10);
  const cdSize = buf.readUInt32LE(eocdOff + 12);
  const cdOffset = buf.readUInt32LE(eocdOff + 16);
  if (
    diskNum !== 0 ||
    cdDisk !== 0 ||
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > eocdOff
  ) {
    return null;
  }

  const entries: ZipCdEntry[] = [];
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== 0x02014b50) {
      return null;
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      return null;
    }
    if (
      (flags & 0x01) !== 0 ||
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      return null;
    }
    if (method !== 0 && method !== 8) {
      return null;
    }
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.push({
      name,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function inflateZipCdEntryNative(
  buf: Buffer,
  entry: ZipCdEntry,
  maxOut: number
): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) {
    throw new Error('BAD_LOCAL_HEADER');
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) {
    throw new Error('BAD_ZIP_RANGE');
  }
  const slice = buf.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (slice.length > maxOut) throw new Error('ZIP_BUDGET_EXCEEDED');
    return slice;
  }
  try {
    const out = zlib.inflateRawSync(slice, { maxOutputLength: maxOut });
    if (out.length > maxOut) throw new Error('ZIP_BUDGET_EXCEEDED');
    return out;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    const msg = (err as Error)?.message ?? '';
    if (
      code === 'ERR_BUFFER_TOO_LARGE' ||
      /maxOutputLength|ZIP_BUDGET_EXCEEDED|Cannot create a Buffer larger/i.test(msg)
    ) {
      throw new Error('ZIP_BUDGET_EXCEEDED');
    }
    throw err;
  }
}

function checkAndExtractZipNative(
  buffer: Buffer,
  maxBytes: number,
  retainEntries: boolean
): { ok: boolean; entries?: Map<string, Buffer> } | null {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    return { ok: true };
  }
  const cd = parseZipCentralDirectory(buffer);
  if (!cd) return null;

  let declaredTotal = 0;
  for (const entry of cd) {
    if (entry.name.endsWith('/')) continue;
    declaredTotal += entry.uncompressedSize;
    if (declaredTotal > maxBytes) {
      return { ok: false };
    }
  }

  const entries = retainEntries ? new Map<string, Buffer>() : undefined;
  let actualTotal = 0;
  try {
    for (const entry of cd) {
      if (entry.name.endsWith('/')) continue;
      const remaining = maxBytes - actualTotal;
      const inflated = inflateZipCdEntryNative(buffer, entry, remaining);
      actualTotal += inflated.length;
      if (actualTotal > maxBytes) {
        return { ok: false };
      }
      if (entries) {
        entries.set(normalizeZipPath(entry.name), inflated);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'ZIP_BUDGET_EXCEEDED') {
      return { ok: false };
    }
    return null;
  }

  return { ok: true, entries };
}

function buildStoreZipBuffer(files: Array<{ name: string; data: Buffer }>): Buffer {
  if (files.length > 0xffff) {
    throw new Error('ZIP entry count exceeds 16-bit central directory limit.');
  }
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const data = file.data;
    const crc = (typeof zlib.crc32 === 'function' ? zlib.crc32(data) : 0) >>> 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(0, 8); // STORE
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, data);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10); // STORE
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);
    cdParts.push(cd);

    offset += local.length + data.length;
  }

  const cdSize = cdParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...cdParts, eocd]);
}

function getZipEntryUncompressedSize(entry: JSZip.JSZipObject): number {
  const meta = (entry as unknown as { _data?: { uncompressedSize?: number } })._data;
  return typeof meta?.uncompressedSize === 'number' && Number.isFinite(meta.uncompressedSize)
    ? Math.max(0, meta.uncompressedSize)
    : 0;
}

function streamZipEntryWithBudget(
  entry: JSZip.JSZipObject,
  maxBytes: number,
  collect: true
): Promise<Buffer>;
function streamZipEntryWithBudget(
  entry: JSZip.JSZipObject,
  maxBytes: number,
  collect: false
): Promise<number>;
function streamZipEntryWithBudget(
  entry: JSZip.JSZipObject,
  maxBytes: number,
  collect: boolean
): Promise<Buffer | number> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    const stream = entry.nodeStream('nodebuffer');
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      (stream as { _helper?: { pause?: () => void } })._helper?.pause?.();
      stream.pause?.();
      (stream as { destroy?: () => void }).destroy?.();
      reject(err);
    };
    stream.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        finishErr(new Error('ZIP_BUDGET_EXCEEDED'));
        return;
      }
      if (collect) chunks.push(chunk);
    });
    stream.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(collect ? Buffer.concat(chunks, bytes) : bytes);
      }
    });
    stream.on('error', (err: Error) => finishErr(err));
  });
}

async function readZipEntryStringWithBudget(
  entry: JSZip.JSZipObject,
  maxBytes: number
): Promise<string | null> {
  if (getZipEntryUncompressedSize(entry) > maxBytes) return null;
  try {
    const buf = await streamZipEntryWithBudget(entry, maxBytes, true);
    return buf.toString('utf8');
  } catch (err) {
    if (err instanceof Error && err.message === 'ZIP_BUDGET_EXCEEDED') {
      return null;
    }
    throw err;
  }
}

const TITLE_PH_REGEX = /<p:ph[^>]*type=['"](?:title|ctrTitle)['"]/i;

async function isZipWithinDecompressedLimit(
  buffer: Buffer,
  maxBytes: number,
  retainNativeEntries = false
): Promise<{ ok: boolean; entries?: Map<string, Buffer>; zip?: JSZip }> {
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    return { ok: true };
  }
  const native = checkAndExtractZipNative(buffer, maxBytes, retainNativeEntries);
  if (native !== null) {
    return native;
  }

  const zip = await JSZip.loadAsync(buffer);
  const files: JSZip.JSZipObject[] = [];
  let declaredTotal = 0;
  zip.forEach((_rel, file) => {
    if (!file.dir) {
      declaredTotal += getZipEntryUncompressedSize(file);
      files.push(file);
    }
  });
  if (declaredTotal > maxBytes) {
    return { ok: false };
  }

  let actualTotal = 0;
  try {
    for (const file of files) {
      const entryBytes = await streamZipEntryWithBudget(file, maxBytes - actualTotal, false);
      actualTotal += entryBytes;
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'ZIP_BUDGET_EXCEEDED') {
      return { ok: false };
    }
    throw err;
  }
  return { ok: true, zip };
}

const SLIDE_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

function safeFromCodePoint(cp: number, raw: string): string {
  if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
    return String.fromCodePoint(cp);
  }
  return raw;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex: string) =>
      safeFromCodePoint(Number.parseInt(hex, 16), m)
    )
    .replace(/&#(\d+);/g, (m, dec: string) =>
      safeFromCodePoint(Number.parseInt(dec, 10), m)
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function decodeTextRunContent(raw: string): string {
  const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(raw);
  if (cdata) {
    return cdata[1];
  }
  return decodeXmlEntities(raw);
}

/**
 * Linear-time XML element extractor (avoids catastrophic regex backtracking on unclosed tags).
 */
function extractXmlTagBodies(xml: string, tagName: string): string[] {
  const bodies: string[] = [];
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let pos = 0;

  while (pos < xml.length) {
    const start = xml.indexOf(openPrefix, pos);
    if (start === -1) break;
    const afterName = xml[start + openPrefix.length];
    if (
      afterName !== undefined &&
      afterName !== '>' &&
      afterName !== '/' &&
      !/\s/.test(afterName)
    ) {
      pos = start + openPrefix.length;
      continue;
    }
    const gt = xml.indexOf('>', start + openPrefix.length);
    if (gt === -1) break;
    if (xml[gt - 1] === '/') {
      pos = gt + 1;
      continue;
    }
    const close = xml.indexOf(closeTag, gt + 1);
    if (close === -1) break;
    bodies.push(xml.slice(gt + 1, close));
    pos = close + closeTag.length;
  }

  return bodies;
}

function stripXmlTagBlocks(xml: string, tagName: string): string {
  const openPrefix = `<${tagName}`;
  const closeTag = `</${tagName}>`;
  let out = '';
  let pos = 0;

  while (pos < xml.length) {
    const start = xml.indexOf(openPrefix, pos);
    if (start === -1) {
      out += xml.slice(pos);
      break;
    }
    const afterName = xml[start + openPrefix.length];
    if (
      afterName !== undefined &&
      afterName !== '>' &&
      afterName !== '/' &&
      !/\s/.test(afterName)
    ) {
      out += xml.slice(pos, start + openPrefix.length);
      pos = start + openPrefix.length;
      continue;
    }
    const gt = xml.indexOf('>', start + openPrefix.length);
    if (gt === -1) {
      out += xml.slice(pos);
      break;
    }
    out += xml.slice(pos, start);
    if (xml[gt - 1] === '/') {
      pos = gt + 1;
      continue;
    }
    const close = xml.indexOf(closeTag, gt + 1);
    if (close === -1) {
      out += xml.slice(start);
      break;
    }
    pos = close + closeTag.length;
  }

  return out;
}

function extractParagraphsFromXml(xmlFragment: string): string[] {
  const paragraphs: string[] = [];
  for (const pBody of extractXmlTagBodies(xmlFragment, 'a:p')) {
    const parts: string[] = [];
    let pos = 0;
    while (pos < pBody.length) {
      const nextT = pBody.indexOf('<a:t', pos);
      const nextBr = pBody.indexOf('<a:br', pos);
      if (nextT === -1 && nextBr === -1) break;

      if (nextBr !== -1 && (nextT === -1 || nextBr < nextT)) {
        const after = pBody[nextBr + 5];
        if (after === '>' || after === '/' || (after !== undefined && /\s/.test(after))) {
          const gt = pBody.indexOf('>', nextBr + 5);
          if (gt === -1) break;
          if (pBody[gt - 1] === '/') {
            parts.push(' ');
            pos = gt + 1;
          } else {
            const close = pBody.indexOf('</a:br>', gt + 1);
            if (close === -1) break;
            parts.push(' ');
            pos = close + 7;
          }
        } else {
          pos = nextBr + 5;
        }
        continue;
      }

      const after = pBody[nextT + 4];
      if (after !== '>' && after !== '/' && (after === undefined || !/\s/.test(after))) {
        pos = nextT + 4;
        continue;
      }
      const gt = pBody.indexOf('>', nextT + 4);
      if (gt === -1) break;
      if (pBody[gt - 1] === '/') {
        pos = gt + 1;
        continue;
      }
      const close = pBody.indexOf('</a:t>', gt + 1);
      if (close === -1) break;
      parts.push(decodeTextRunContent(pBody.slice(gt + 1, close)));
      pos = close + 6;
    }

    const line = parts.join('').replace(/\s+/g, ' ').trim();
    if (line) {
      paragraphs.push(line);
    }
  }
  return paragraphs;
}

function extractTablesFromXml(slideXml: string): string[][][] {
  const tables: string[][][] = [];
  for (const tblBody of extractXmlTagBodies(slideXml, 'a:tbl')) {
    const rows: string[][] = [];
    for (const trBody of extractXmlTagBodies(tblBody, 'a:tr')) {
      const cells: string[] = [];
      for (const tcBody of extractXmlTagBodies(trBody, 'a:tc')) {
        cells.push(extractParagraphsFromXml(tcBody).join(' / '));
      }
      if (cells.length > 0) {
        rows.push(cells);
      }
    }
    if (rows.length > 0) {
      tables.push(rows);
    }
  }
  return tables;
}

function extractRelationshipTargets(relsXml: string): string[] {
  const targets: string[] = [];
  let pos = 0;
  while (pos < relsXml.length) {
    const start = relsXml.indexOf('<Relationship', pos);
    if (start === -1) break;
    const after = relsXml[start + 13];
    if (after !== undefined && after !== '>' && after !== '/' && !/\s/.test(after)) {
      pos = start + 13;
      continue;
    }
    const gt = relsXml.indexOf('>', start + 13);
    if (gt === -1) break;
    const tagChunk = relsXml.slice(start, gt + 1);
    const attrMatch = /\bTarget=['"]([^'"]+)['"]/.exec(tagChunk);
    if (attrMatch) {
      targets.push(decodeXmlEntities(attrMatch[1]));
    }
    pos = gt + 1;
  }
  return targets;
}

export async function previewExcelBuffer(
  buffer: Buffer,
  ext = '.xlsx',
  detailMode: PreviewDetailMode = 'focused'
): Promise<ExplorerPreviewResult> {
  const maxSheets =
    detailMode === 'focused' ? MAX_EXCEL_SHEETS_FOCUSED : MAX_EXCEL_SHEETS_FULL;
  const maxRows =
    detailMode === 'focused' ? MAX_EXCEL_ROWS_FOCUSED : MAX_EXCEL_ROWS_FULL;
  const maxColsLimit =
    detailMode === 'focused' ? MAX_EXCEL_COLS_FOCUSED : MAX_EXCEL_COLS_FULL;

  try {
    const zipCheck = await isZipWithinDecompressedLimit(buffer, MAX_OFFICE_UNCOMPRESSED_BYTES);
    if (!zipCheck.ok) {
      return {
        kind: 'unsupported',
        ext,
        sizeBytes: buffer.length,
        reason: 'Spreadsheet decompressed size exceeds Quick Preview safety limit.',
      };
    }

    const workbook = XLSX.read(buffer, {
      type: 'buffer',
      cellDates: true,
      cellHTML: false,
      cellFormula: false,
      sheetRows: maxRows + 1,
      sheets: Array.from({ length: maxSheets }, (_, i) => i),
    });

    const totalSheets = workbook.SheetNames.length;
    const truncatedSheets = totalSheets > maxSheets;
    const sheets: ExcelPreviewSheet[] = workbook.SheetNames.slice(0, maxSheets).map((name) => {
      const sheet = workbook.Sheets[name];
      let sheetToJsonOpts: XLSX.Sheet2JSONOpts = {
        header: 1,
        raw: false,
        defval: '',
      };
      let declaredBeyondCols = false;
      const refStr = typeof sheet?.['!ref'] === 'string' ? sheet['!ref'] : undefined;
      if (refStr) {
        try {
          const decoded = XLSX.utils.decode_range(refStr);
          const colSpan = decoded.e.c - decoded.s.c + 1;
          if (colSpan > maxColsLimit + 1) {
            declaredBeyondCols = true;
            sheetToJsonOpts = {
              ...sheetToJsonOpts,
              range: XLSX.utils.encode_range({
                s: decoded.s,
                e: {
                  r: Math.min(decoded.e.r, decoded.s.r + maxRows),
                  c: decoded.s.c + maxColsLimit,
                },
              }),
            };
          }
        } catch {
          // Ignore malformed !ref and let sheet_to_json handle defaults
        }
      }

      const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, sheetToJsonOpts);

      const truncatedRows = rawRows.length > maxRows;
      const boundedRows = rawRows.slice(0, maxRows);
      let maxCols = 0;
      for (const row of boundedRows) {
        if (Array.isArray(row) && row.length > maxCols) {
          maxCols = row.length;
        }
      }
      if (declaredBeyondCols && sheet) {
        const decodedRef =
          typeof refStr === 'string' ? XLSX.utils.decode_range(refStr) : null;
        const capColLimit = (decodedRef?.s.c ?? 0) + maxColsLimit;
        const capRowStart = decodedRef?.s.r ?? 0;
        const capRowLimit = capRowStart + maxRows;
        for (const key of Object.keys(sheet)) {
          if (key.startsWith('!')) continue;
          const cell = XLSX.utils.decode_cell(key);
          if (cell.c >= capColLimit && cell.r >= capRowStart && cell.r <= capRowLimit) {
            maxCols = Math.max(maxCols, maxColsLimit + 1);
            break;
          }
        }
      }
      const truncatedCols = maxCols > maxColsLimit;
      const colWidth = Math.min(maxCols, maxColsLimit);

      const rows = boundedRows.map((row) => {
        const cells = Array.isArray(row) ? row : [];
        const normalized: string[] = [];
        for (let c = 0; c < colWidth; c++) {
          const val = cells[c];
          normalized.push(val === null || val === undefined ? '' : String(val));
        }
        return normalized;
      });

      return {
        name,
        rows,
        totalRows: boundedRows.length,
        totalCols: colWidth,
        truncatedRows,
        truncatedCols,
      };
    });

    return {
      kind: 'excel',
      sheets,
      totalSheets,
      truncatedSheets,
    };
  } catch {
    return {
      kind: 'unsupported',
      ext,
      sizeBytes: buffer.length,
      reason: 'Could not preview this spreadsheet (password-protected or corrupted).',
    };
  }
}

function truncateWordHtmlFocused(html: string): { html: string; truncated: boolean } {
  const tagRe = /<(\/?)(p|h[1-6]|table|ul|ol|blockquote|pre)\b[^>]*>/gi;
  let blocks = 0;
  let containerDepth = 0;
  let lastValidEnd = -1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const isContainer =
      tag === 'table' || tag === 'ul' || tag === 'ol' || tag === 'blockquote';
    if (!isClose) {
      if (isContainer) containerDepth += 1;
      continue;
    }
    if (isContainer && containerDepth > 0) {
      containerDepth -= 1;
    }
    if (containerDepth > 0) continue;

    const endIdx = m.index + m[0].length;
    blocks += 1;
    if (endIdx <= MAX_WORD_HTML_CHARS_FOCUSED) {
      lastValidEnd = endIdx;
    }
    if (blocks >= MAX_WORD_BLOCKS_FOCUSED || endIdx >= MAX_WORD_HTML_CHARS_FOCUSED) {
      if (lastValidEnd > 0 && lastValidEnd < html.length) {
        return { html: html.slice(0, lastValidEnd), truncated: true };
      }
      if (endIdx < html.length) {
        return { html: html.slice(0, endIdx), truncated: true };
      }
      break;
    }
  }
  if (html.length > MAX_WORD_HTML_CHARS_FOCUSED * 2) {
    const strippedImgs = html.replace(/<img\b[^>]*>/gi, '');
    if (strippedImgs.length < html.length) {
      return {
        html: strippedImgs.slice(0, MAX_WORD_HTML_CHARS_FOCUSED),
        truncated: true,
      };
    }
    return {
      html: html.slice(0, MAX_WORD_HTML_CHARS_FOCUSED),
      truncated: true,
    };
  }
  return { html, truncated: false };
}

function findXmlTagEnd(xml: string, start: number): number {
  let quote: string | null = null;
  for (let i = start + 1; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Slices large Word document XML down to the first N top-level body blocks so
 * focused previews avoid converting thousands of paragraphs in Mammoth.
 */
function trimWordDocumentXmlFocused(
  xml: string,
  maxBlocks = MAX_WORD_FOCUSED_XML_BLOCKS
): { xml: string; trimmed: boolean } {
  const bodyMatch = /<w:body\b/i.exec(xml);
  if (!bodyMatch) return { xml, trimmed: false };
  const bodyGt = findXmlTagEnd(xml, bodyMatch.index);
  if (bodyGt === -1 || xml[bodyGt - 1] === '/') return { xml, trimmed: false };

  let pos = bodyGt + 1;
  let depth = 0;
  let topBlocks = 0;

  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) break;

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) return { xml, trimmed: false };
      pos = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) return { xml, trimmed: false };
      pos = end + 2;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) return { xml, trimmed: false };
      pos = end + 3;
      continue;
    }

    const gt = findXmlTagEnd(xml, lt);
    if (gt === -1) return { xml, trimmed: false };

    if (xml[lt + 1] === '/') {
      const tagName = xml.slice(lt + 2, gt).trim().toLowerCase();
      if (tagName === 'w:body' && depth === 0) {
        break;
      }
      if (depth > 0) depth -= 1;
      if (depth === 0) {
        topBlocks += 1;
        if (topBlocks >= maxBlocks) {
          const rest = xml.slice(gt + 1);
          const hasMoreContent = /<(?:w:p|w:tbl|w:sdt)\b/i.test(rest);
          if (hasMoreContent) {
            return {
              xml: `${xml.slice(0, gt + 1)}</w:body></w:document>`,
              trimmed: true,
            };
          }
          return { xml, trimmed: false };
        }
      }
    } else if (xml[gt - 1] !== '/') {
      depth += 1;
    } else if (depth === 0) {
      topBlocks += 1;
    }

    pos = gt + 1;
  }

  return { xml, trimmed: false };
}

export async function previewWordBuffer(
  buffer: Buffer,
  detailMode: PreviewDetailMode = 'focused'
): Promise<ExplorerPreviewResult> {
  try {
    const zipCheck = await isZipWithinDecompressedLimit(
      buffer,
      MAX_OFFICE_UNCOMPRESSED_BYTES,
      detailMode === 'focused'
    );
    if (!zipCheck.ok) {
      return {
        kind: 'unsupported',
        ext: '.docx',
        sizeBytes: buffer.length,
        reason: 'Word document decompressed size exceeds Quick Preview safety limit.',
      };
    }

    let inputBuffer = buffer;
    let didPreTrim = false;
    let skippedImages = false;

    if (detailMode === 'focused' && zipCheck.entries) {
      let docKey: string | null = null;
      let mediaTotal = 0;
      for (const [k, v] of zipCheck.entries) {
        const low = k.toLowerCase();
        if (low === 'word/document.xml') docKey = k;
        else if (low.startsWith('word/media/')) mediaTotal += v.length;
      }
      const docBuf = docKey ? zipCheck.entries.get(docKey) : undefined;
      if (
        (docBuf && docBuf.length > MIN_WORD_XML_TRIM_BYTES) ||
        mediaTotal > MAX_WORD_FOCUSED_MEDIA_BYTES
      ) {
        const filesToPack: Array<{ name: string; data: Buffer }> = [];
        let packedMediaBytes = 0;
        for (const [k, v] of zipCheck.entries) {
          const low = k.toLowerCase();
          if (low.startsWith('word/embeddings/') || low.startsWith('customxml/')) {
            continue;
          }
          if (low.startsWith('word/media/')) {
            if (packedMediaBytes + v.length > MAX_WORD_FOCUSED_MEDIA_BYTES) {
              skippedImages = true;
              continue;
            }
            packedMediaBytes += v.length;
          }
          if (k === docKey && docBuf && docBuf.length > MIN_WORD_XML_TRIM_BYTES) {
            const trimmedXml = trimWordDocumentXmlFocused(docBuf.toString('utf8'));
            if (trimmedXml.trimmed) {
              didPreTrim = true;
              filesToPack.push({ name: k, data: Buffer.from(trimmedXml.xml, 'utf8') });
              continue;
            }
          }
          filesToPack.push({ name: k, data: v });
        }
        try {
          inputBuffer = buildStoreZipBuffer(filesToPack);
        } catch {
          didPreTrim = false;
          skippedImages = false;
          inputBuffer = buffer;
        }
      }
    }

    let focusedImgCount = 0;
    let focusedImgBytes = 0;
    const mammothOpts: Parameters<typeof mammoth.convertToHtml>[1] =
      detailMode === 'focused'
        ? {
            convertImage: mammoth.images.imgElement(async (image) => {
              if (
                focusedImgCount >= 6 ||
                focusedImgBytes >= MAX_WORD_FOCUSED_MEDIA_BYTES
              ) {
                skippedImages = true;
                return { src: '' };
              }
              const imgBuf = await image.readAsBuffer();
              if (
                focusedImgBytes + imgBuf.length > MAX_WORD_FOCUSED_MEDIA_BYTES
              ) {
                skippedImages = true;
                return { src: '' };
              }
              focusedImgCount += 1;
              focusedImgBytes += imgBuf.length;
              return {
                src: `data:${image.contentType};base64,${imgBuf.toString('base64')}`,
              };
            }),
          }
        : undefined;

    let result: Awaited<ReturnType<typeof mammoth.convertToHtml>>;
    try {
      result = await mammoth.convertToHtml({ buffer: inputBuffer }, mammothOpts);
    } catch (trimmedErr) {
      if (!didPreTrim) throw trimmedErr;
      didPreTrim = false;
      skippedImages = false;
      focusedImgCount = 0;
      focusedImgBytes = 0;
      result = await mammoth.convertToHtml({ buffer }, mammothOpts);
    }
    const warnings = result.messages.map((m) => m.message);
    if (detailMode === 'focused') {
      const sliced = truncateWordHtmlFocused(result.value);
      return {
        kind: 'word',
        html: sliced.html,
        warnings,
        truncated: sliced.truncated || didPreTrim || skippedImages,
      };
    }
    return {
      kind: 'word',
      html: result.value,
      warnings,
      truncated: false,
    };
  } catch {
    return {
      kind: 'unsupported',
      ext: '.docx',
      sizeBytes: buffer.length,
      reason: 'Could not preview this Word document (password-protected or corrupted).',
    };
  }
}

export async function previewPptxBuffer(
  buffer: Buffer,
  detailMode: PreviewDetailMode = 'focused'
): Promise<ExplorerPreviewResult> {
  const maxSlides =
    detailMode === 'focused' ? MAX_PPTX_SLIDES_FOCUSED : MAX_PPTX_SLIDES_FULL;
  try {
    const zipCheck = await isZipWithinDecompressedLimit(
      buffer,
      MAX_OFFICE_UNCOMPRESSED_BYTES,
      true
    );
    if (!zipCheck.ok || (!zipCheck.entries && !zipCheck.zip)) {
      return {
        kind: 'unsupported',
        ext: '.pptx',
        sizeBytes: buffer.length,
        reason: 'Presentation decompressed size exceeds Quick Preview safety limit.',
      };
    }

    const nativeEntries = zipCheck.entries;
    const nativeLowerMap = new Map<string, Buffer>();
    if (nativeEntries) {
      for (const [k, v] of nativeEntries) {
        nativeLowerMap.set(k.toLowerCase(), v);
      }
    }
    const zip = zipCheck.zip;

    const readEntryString = async (
      relPath: string,
      budget: number
    ): Promise<string | null> => {
      if (nativeEntries) {
        const hit = nativeEntries.get(relPath) ?? nativeLowerMap.get(relPath.toLowerCase());
        if (!hit) return null;
        return hit.length > budget ? null : hit.toString('utf8');
      }
      const entry = zip?.file(relPath);
      return entry ? readZipEntryStringWithBudget(entry, budget) : null;
    };

    const readEntryBytes = async (
      relPath: string,
      budget: number
    ): Promise<Buffer | null> => {
      if (nativeEntries) {
        const hit = nativeEntries.get(relPath) ?? nativeLowerMap.get(relPath.toLowerCase());
        if (!hit || hit.length > budget) return null;
        return hit;
      }
      const mediaFile = zip?.file(relPath);
      if (!mediaFile || getZipEntryUncompressedSize(mediaFile) > budget) {
        return null;
      }
      try {
        return await streamZipEntryWithBudget(mediaFile, budget, true);
      } catch (err) {
        if (err instanceof Error && err.message === 'ZIP_BUDGET_EXCEEDED') {
          return null;
        }
        throw err;
      }
    };

    const slideEntries: Array<{ num: number; filePath: string }> = [];
    if (nativeEntries) {
      for (const relativePath of nativeEntries.keys()) {
        const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(relativePath);
        if (match) {
          slideEntries.push({
            num: Number.parseInt(match[1], 10),
            filePath: relativePath,
          });
        }
      }
    } else if (zip) {
      zip.forEach((relativePath, file) => {
        if (file.dir) return;
        const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(relativePath);
        if (match) {
          slideEntries.push({
            num: Number.parseInt(match[1], 10),
            filePath: relativePath,
          });
        }
      });
    }

    slideEntries.sort((a, b) => a.num - b.num);
    const totalSlides = slideEntries.length;
    let hitByteBudget = false;
    const slice = slideEntries.slice(0, maxSlides);

    const slides: PptxPreviewSlide[] = [];
    let extractedBytes = 0;

    for (let i = 0; i < slice.length; i++) {
      if (extractedBytes >= MAX_PPTX_EXTRACTED_BYTES) {
        hitByteBudget = true;
        break;
      }
      const { num, filePath } = slice[i];
      const slideXml = await readEntryString(
        filePath,
        MAX_PPTX_EXTRACTED_BYTES - extractedBytes
      );
      if (slideXml === null) {
        if (nativeEntries ? nativeEntries.has(filePath) : Boolean(zip?.file(filePath))) {
          hitByteBudget = true;
          break;
        }
        continue;
      }
      extractedBytes += Buffer.byteLength(slideXml, 'utf8');

      // Strip tables before extracting shape paragraphs so table text isn't duplicated
      const slideXmlWithoutTables = stripXmlTagBlocks(slideXml, 'a:tbl');
      const tables = extractTablesFromXml(slideXml);

      let title = '';
      const paragraphs: string[] = [];

      for (const spBody of extractXmlTagBodies(slideXmlWithoutTables, 'p:sp')) {
        const isTitleShape = TITLE_PH_REGEX.test(spBody);
        const spParagraphs = extractParagraphsFromXml(spBody);
        if (spParagraphs.length === 0) continue;

        if (isTitleShape && !title) {
          title = spParagraphs.join(' — ');
        } else {
          paragraphs.push(...spParagraphs);
        }
      }

      if (!title && paragraphs.length > 0) {
        title = paragraphs.shift()!;
      }

      const notesParts: string[] = [];
      const images: string[] = [];

      const relsPath = `ppt/slides/_rels/slide${num}.xml.rels`;
      const relsXml = await readEntryString(
        relsPath,
        MAX_PPTX_EXTRACTED_BYTES - extractedBytes
      );
      if (relsXml) {
        extractedBytes += Buffer.byteLength(relsXml, 'utf8');
        for (const targetRaw of extractRelationshipTargets(relsXml)) {
          const resolved = targetRaw.startsWith('/')
            ? path.posix.normalize(targetRaw).replace(/^\/+/, '')
            : path.posix.normalize(path.posix.join('ppt/slides', targetRaw)).replace(/^\/+/, '');

          if (/notesSlides\/notesSlide\d+\.xml$/i.test(resolved)) {
            const notesXml = await readEntryString(
              resolved,
              MAX_PPTX_EXTRACTED_BYTES - extractedBytes
            );
            if (notesXml) {
              extractedBytes += Buffer.byteLength(notesXml, 'utf8');
              const strippedNotes = stripXmlTagBlocks(notesXml, 'a:fld');
              const txt = extractParagraphsFromXml(strippedNotes).join('\n');
              if (txt) notesParts.push(txt);
            }
          } else if (
            images.length < MAX_SLIDE_IMAGES &&
            /^ppt\/media\//i.test(resolved) &&
            extractedBytes < MAX_PPTX_EXTRACTED_BYTES
          ) {
            const ext = path.posix.extname(resolved).toLowerCase();
            const mime = SLIDE_IMAGE_MIME[ext];
            if (mime) {
              const imgBudget = Math.min(
                MAX_SLIDE_IMAGE_BYTES,
                MAX_PPTX_EXTRACTED_BYTES - extractedBytes
              );
              const imgBuf = await readEntryBytes(resolved, imgBudget);
              if (imgBuf) {
                extractedBytes += imgBuf.length;
                images.push(`data:${mime};base64,${imgBuf.toString('base64')}`);
              }
            }
          }
        }
      }

      slides.push({
        slideNumber: i + 1,
        title,
        paragraphs,
        tables,
        notes: notesParts.join('\n'),
        images,
      });
    }

    const truncated = totalSlides > maxSlides || hitByteBudget;
    return { kind: 'pptx', slides, totalSlides, truncated };
  } catch {
    return {
      kind: 'unsupported',
      ext: '.pptx',
      sizeBytes: buffer.length,
      reason: 'Could not preview this presentation (password-protected or corrupted).',
    };
  }
}

export function validateOfficePreviewSize(ext: string, sizeBytes: number): string | null {
  if (EXCEL_PREVIEW_EXTS.has(ext) && sizeBytes > MAX_EXCEL_BYTES) {
    return 'Spreadsheet exceeds 25 MB Quick Preview limit.';
  }
  if (WORD_PREVIEW_EXTS.has(ext) && sizeBytes > MAX_WORD_BYTES) {
    return 'Word document exceeds 20 MB Quick Preview limit.';
  }
  if (PPTX_PREVIEW_EXTS.has(ext) && sizeBytes > MAX_PPTX_BYTES) {
    return 'Presentation exceeds 30 MB Quick Preview limit.';
  }
  return null;
}
