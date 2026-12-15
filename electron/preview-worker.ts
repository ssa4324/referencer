import fs from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import type { ExplorerPreviewResult, PreviewDetailMode } from '../src/core/types';
import {
  EXCEL_PREVIEW_EXTS,
  PPTX_PREVIEW_EXTS,
  WORD_PREVIEW_EXTS,
  previewExcelBuffer,
  previewPptxBuffer,
  previewWordBuffer,
  validateOfficePreviewSize,
} from './office-preview';

function isUncPath(targetPath: string): boolean {
  return /^(\\\\|\/\/)/.test(targetPath.trim());
}

export interface PreviewWorkerRequest {
  id: number;
  absPath: string;
  ext: string;
  detailMode: PreviewDetailMode;
}

export interface PreviewWorkerResponse {
  id: number;
  ok: boolean;
  result?: ExplorerPreviewResult;
  error?: string;
}

if (parentPort) {
  parentPort.on('message', async (msg: PreviewWorkerRequest) => {
    try {
      if (!msg?.absPath || isUncPath(msg.absPath)) {
        throw new Error('Remote or invalid preview path blocked.');
      }
      const realAbs = await fs.realpath(msg.absPath);
      if (isUncPath(realAbs)) {
        throw new Error('Remote preview target blocked.');
      }
      const stat = await fs.stat(realAbs);
      if (!stat.isFile()) {
        throw new Error('Preview target is not a regular file.');
      }
      const sizeReason = validateOfficePreviewSize(msg.ext, stat.size);
      if (sizeReason) {
        parentPort?.postMessage({
          id: msg.id,
          ok: true,
          result: {
            kind: 'unsupported',
            ext: msg.ext,
            sizeBytes: stat.size,
            reason: sizeReason,
          },
        } satisfies PreviewWorkerResponse);
        return;
      }
      const buf = await fs.readFile(realAbs);
      const actualSizeReason = validateOfficePreviewSize(msg.ext, buf.length);
      if (actualSizeReason) {
        parentPort?.postMessage({
          id: msg.id,
          ok: true,
          result: {
            kind: 'unsupported',
            ext: msg.ext,
            sizeBytes: buf.length,
            reason: actualSizeReason,
          },
        } satisfies PreviewWorkerResponse);
        return;
      }
      let result: ExplorerPreviewResult;
      if (EXCEL_PREVIEW_EXTS.has(msg.ext)) {
        result = await previewExcelBuffer(buf, msg.ext, msg.detailMode);
      } else if (WORD_PREVIEW_EXTS.has(msg.ext)) {
        result = await previewWordBuffer(buf, msg.detailMode);
      } else if (PPTX_PREVIEW_EXTS.has(msg.ext)) {
        result = await previewPptxBuffer(buf, msg.detailMode);
      } else {
        result = {
          kind: 'unsupported',
          ext: msg.ext,
          sizeBytes: buf.length,
          reason: 'Unsupported Office preview format.',
        };
      }
      const reply: PreviewWorkerResponse = { id: msg.id, ok: true, result };
      parentPort?.postMessage(reply);
    } catch (err) {
      const reply: PreviewWorkerResponse = {
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : 'Preview worker failed.',
      };
      parentPort?.postMessage(reply);
    }
  });
}
