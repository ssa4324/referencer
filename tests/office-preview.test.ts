import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  previewExcelBuffer,
  previewPptxBuffer,
  previewWordBuffer,
  validateOfficePreviewSize,
} from '../electron/office-preview';

describe('office-preview hardening & parsing', () => {
  it('validates per-format compressed size limits', () => {
    expect(validateOfficePreviewSize('.xlsx', 25 * 1024 * 1024)).toBeNull();
    expect(validateOfficePreviewSize('.xlsx', 25 * 1024 * 1024 + 1)).toMatch(
      /25 MB/
    );
    expect(validateOfficePreviewSize('.docx', 20 * 1024 * 1024 + 1)).toMatch(
      /20 MB/
    );
    expect(validateOfficePreviewSize('.pptx', 30 * 1024 * 1024 + 1)).toMatch(
      /30 MB/
    );
  });

  it('rejects highly compressible ZIP bombs that exceed actual decompressed limit', async () => {
    // 85 MB of zeros compresses to < 100 KB, exceeding the 80 MB actual decompressed cap
    const zip = new JSZip();
    zip.file('word/document.xml', Buffer.alloc(85 * 1024 * 1024, 'A'));
    const bombBuf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 9 },
    });

    const wordRes = await previewWordBuffer(bombBuf);
    expect(wordRes.kind).toBe('unsupported');
    if (wordRes.kind === 'unsupported') {
      expect(wordRes.reason).toMatch(/safety limit/i);
    }

    const excelRes = await previewExcelBuffer(bombBuf, '.xlsx');
    expect(excelRes.kind).toBe('unsupported');
    if (excelRes.kind === 'unsupported') {
      expect(excelRes.reason).toMatch(/safety limit/i);
    }
  });

  it('extracts PPTX slides cleanly including <a:br/> line breaks and CDATA runs', async () => {
    const zip = new JSZip();
    zip.file(
      'ppt/slides/slide1.xml',
      `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
        <p:cSld><p:spTree>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>Audit &amp; Review</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp>
            <p:txBody>
              <a:p><a:r><a:t>Line One</a:t></a:r><a:br/><a:r><a:t><![CDATA[Line <Two>]]></a:t></a:r></a:p>
            </p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:sld>`
    );

    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const res = await previewPptxBuffer(buf);
    expect(res.kind).toBe('pptx');
    if (res.kind === 'pptx') {
      expect(res.slides).toHaveLength(1);
      expect(res.slides[0].title).toBe('Audit & Review');
      expect(res.slides[0].paragraphs).toEqual(['Line One Line <Two>']);
    }
  });

  it('caps focused PPTX preview at 5 slides while allowing full preview beyond 5 slides', async () => {
    const zip = new JSZip();
    for (let i = 1; i <= 7; i++) {
      zip.file(
        `ppt/slides/slide${i}.xml`,
        `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
          <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Slide ${i}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
        </p:sld>`
      );
    }

    const buf = await zip.generateAsync({ type: 'nodebuffer' });
    const focused = await previewPptxBuffer(buf, 'focused');
    expect(focused.kind).toBe('pptx');
    if (focused.kind === 'pptx') {
      expect(focused.slides).toHaveLength(5);
      expect(focused.totalSlides).toBe(7);
      expect(focused.truncated).toBe(true);
    }

    const full = await previewPptxBuffer(buf, 'full');
    expect(full.kind).toBe('pptx');
    if (full.kind === 'pptx') {
      expect(full.slides).toHaveLength(7);
      expect(full.truncated).toBe(false);
    }
  });

  it('returns unsupported gracefully for corrupted buffers', async () => {
    const res = await previewWordBuffer(Buffer.from('not-a-valid-zip'));
    expect(res.kind).toBe('unsupported');
  });

  it('caps focused Excel preview at 3 sheets while reporting total sheet count', async () => {
    const wb = XLSX.utils.book_new();
    for (let i = 1; i <= 5; i++) {
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[`Cell ${i}`]]), `S${i}`);
    }
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const focused = await previewExcelBuffer(buf, '.xlsx', 'focused');
    expect(focused.kind).toBe('excel');
    if (focused.kind === 'excel') {
      expect(focused.sheets).toHaveLength(3);
      expect(focused.totalSheets).toBe(5);
      expect(focused.truncatedSheets).toBe(true);
    }
  });

  it('pre-trims large Word documents in focused mode while keeping full mode complete', async () => {
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>'
    );
    zip.file(
      '_rels/.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
    );
    const paras = Array.from(
      { length: 900 },
      (_, i) =>
        `<w:p><w:r><w:t>Audit Paragraph Marker ${i + 1} with extended narrative details for financial compliance review.</w:t></w:r></w:p>`
    ).join('');
    zip.file(
      'word/document.xml',
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras}</w:body></w:document>`
    );

    // Use streamFiles: true so ZIP entries also exercise bit-3 data descriptors
    const buf = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      streamFiles: true,
    });

    const focused = await previewWordBuffer(buf, 'focused');
    expect(focused.kind).toBe('word');
    if (focused.kind === 'word') {
      expect(focused.truncated).toBe(true);
      expect(focused.html).toContain('Audit Paragraph Marker 1 ');
      expect(focused.html).not.toContain('Audit Paragraph Marker 900 ');
    }

    const full = await previewWordBuffer(buf, 'full');
    expect(full.kind).toBe('word');
    if (full.kind === 'word') {
      expect(full.truncated).toBe(false);
      expect(full.html).toContain('Audit Paragraph Marker 900 ');
    }
  });
});
