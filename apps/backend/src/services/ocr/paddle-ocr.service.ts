import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { v4 as uuidv4 } from 'uuid';
import type { OcrPreviewResult } from '@doubtsolver/shared';

export interface LocalOcrRequest {
  imageBase64: string;
  mimeType: string;
  languageHint?: 'auto' | 'english' | 'gujarati' | 'hindi';
}

interface WorkerResponseLine {
  id?: string;
  ok?: boolean;
  error?: string;
  result?: Partial<OcrPreviewResult>;
}

const DEFAULT_OCR_TIMEOUT_MS = 35_000;
const DEFAULT_COLD_START_GRACE_MS = 90_000;
const MAX_OCR_QUEUE_DEPTH = Number(process.env.MAX_OCR_QUEUE_DEPTH) || 8;

function resolveRepoRoot(): string {
  const cwd = process.cwd();
  const candidates = [
    cwd,
    path.resolve(cwd, '..', '..'),
    path.resolve(__dirname, '../../../../..'),
    path.resolve(__dirname, '../../../..'),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'apps', 'backend', 'scripts', 'paddle_ocr_worker.py'))
    ) {
      return dir;
    }
  }
  return cwd;
}

export function resolvePaddleOcrPythonPath(): string {
  const configured = process.env.PADDLEOCR_PYTHON?.trim();
  if (configured && fs.existsSync(configured)) {
    return configured;
  }

  const root = resolveRepoRoot();
  const venvCandidates = [
    path.join(root, '.venv-ocr', 'Scripts', 'python.exe'),
    path.join(root, '.venv-ocr', 'bin', 'python'),
    path.join(root, 'apps', 'backend', '.venv-ocr', 'Scripts', 'python.exe'),
    path.join(root, 'apps', 'backend', '.venv-ocr', 'bin', 'python'),
  ];

  for (const candidate of venvCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  return process.platform === 'win32' ? 'python' : 'python3';
}

export function resolvePaddleOcrWorkerScriptPath(): string {
  const root = resolveRepoRoot();
  const direct = path.join(root, 'apps', 'backend', 'scripts', 'paddle_ocr_worker.py');
  if (fs.existsSync(direct)) {
    return direct;
  }
  return path.resolve(__dirname, '../../../scripts/paddle_ocr_worker.py');
}

function normalizeOcrResult(raw: Partial<OcrPreviewResult>): OcrPreviewResult {
  const status =
    raw.status === 'unreadable' || raw.status === 'needs_diagram_description'
      ? raw.status
      : 'ok';

  return {
    status,
    extractedText: typeof raw.extractedText === 'string' ? raw.extractedText : '',
    confidence:
      typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
        ? Math.max(0, Math.min(1, Number(raw.confidence.toFixed(4))))
        : 0,
    lineCount:
      typeof raw.lineCount === 'number' && Number.isFinite(raw.lineCount)
        ? Math.max(0, Math.trunc(raw.lineCount))
        : 0,
    diagramDetected: Boolean(raw.diagramDetected),
    requiresDiagramDescription: Boolean(raw.requiresDiagramDescription),
    blurScore:
      typeof raw.blurScore === 'number' && Number.isFinite(raw.blurScore)
        ? Number(raw.blurScore.toFixed(2))
        : 0,
    // Hard invariant: local PaddleOCR only, never cloud vision
    provider: 'paddleocr_local',
    cloudVisionUsed: false,
    warningMessage: typeof raw.warningMessage === 'string' ? raw.warningMessage : undefined,
  };
}

class LocalPaddleOcrService {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private initializedWarm = false;
  private tailPromise: Promise<void> = Promise.resolve();
  private pending = new Map<
    string,
    {
      resolve: (value: OcrPreviewResult) => void;
      reject: (reason: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  private getTimeoutMs(): number {
    const raw = Number(process.env.OCR_TIMEOUT_MS);
    const base =
      Number.isFinite(raw) && raw >= 2000 && raw <= 180_000
        ? Math.trunc(raw)
        : DEFAULT_OCR_TIMEOUT_MS;

    if (!this.initializedWarm) {
      const coldRaw = Number(process.env.OCR_INIT_TIMEOUT_MS);
      const cold =
        Number.isFinite(coldRaw) && coldRaw >= 5000 && coldRaw <= 240_000
          ? Math.trunc(coldRaw)
          : DEFAULT_COLD_START_GRACE_MS;
      return Math.max(base, cold);
    }

    return base;
  }

  private teardownWorker(reason: string): void {
    const currentChild = this.child;
    const currentRl = this.rl;
    this.child = null;
    this.rl = null;
    this.initializedWarm = false;

    if (currentRl) {
      try {
        currentRl.close();
      } catch {
        // ignore close errors
      }
    }

    if (currentChild && !currentChild.killed) {
      try {
        currentChild.kill('SIGKILL');
      } catch {
        // ignore kill errors
      }
    }

    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(new Error(reason));
    }
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }

    const pythonExe = resolvePaddleOcrPythonPath();
    const scriptPath = resolvePaddleOcrWorkerScriptPath();

    if (!fs.existsSync(scriptPath)) {
      throw new Error('Local OCR worker script not found.');
    }

    const child = spawn(pythonExe, [scriptPath, '--serve'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True',
      },
      windowsHide: true,
    });

    this.child = child;
    this.initializedWarm = false;

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    this.rl = rl;

    rl.on('line', (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;

      let parsed: WorkerResponseLine;
      try {
        parsed = JSON.parse(trimmed) as WorkerResponseLine;
      } catch {
        return;
      }

      if (!parsed.id) return;
      const waiter = this.pending.get(parsed.id);
      if (!waiter) return;

      clearTimeout(waiter.timer);
      this.pending.delete(parsed.id);
      this.initializedWarm = true;

      if (!parsed.ok) {
        waiter.reject(
          new Error(
            parsed.error ||
              'Local OCR could not read this image. Please upload a clearer photo or type your question.'
          )
        );
        return;
      }

      waiter.resolve(normalizeOcrResult(parsed.result || {}));
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim();
      if (text && !text.includes('INFO:') && text.length <= 500) {
        console.warn('[Local PaddleOCR Worker]', text);
      }
    });

    child.on('error', (err) => {
      this.teardownWorker(
        `Local OCR process failed to start: ${err.message}. Please try typing your question.`
      );
    });

    child.on('exit', (code) => {
      if (this.child === child) {
        this.teardownWorker(
          `Local OCR worker exited unexpectedly (code=${code ?? 'unknown'}). Please try again or type your question.`
        );
      }
    });

    return child;
  }

  private queuedCount = 0;

  async extractQuestionText(input: LocalOcrRequest): Promise<OcrPreviewResult> {
    if (this.queuedCount >= MAX_OCR_QUEUE_DEPTH) {
      throw new Error(
        'Local OCR queue is temporarily busy. Please wait a few seconds or type your question.'
      );
    }

    const cleanBase64 = input.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    if (!cleanBase64 || cleanBase64.length < 16) {
      return normalizeOcrResult({
        status: 'unreadable',
        extractedText: '',
        confidence: 0,
        lineCount: 0,
        blurScore: 0,
        warningMessage: 'Image data appears empty or unreadable. Please upload a clearer photo or type your question.',
      });
    }

    this.queuedCount += 1;
    const run = async (): Promise<OcrPreviewResult> => {
      const worker = this.ensureWorker();
      const requestId = uuidv4();
      const timeoutMs = this.getTimeoutMs();

      return await new Promise<OcrPreviewResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pending.delete(requestId);
          this.teardownWorker(
            'Local OCR timed out while reading the photo. Please upload a clearer cropped photo or type your question.'
          );
        }, timeoutMs);

        this.pending.set(requestId, { resolve, reject, timer });

        const payload = JSON.stringify({
          id: requestId,
          imageBase64: cleanBase64,
          mimeType: input.mimeType,
          languageHint: input.languageHint || 'auto',
        });

        try {
          worker.stdin.write(`${payload}\n`, 'utf8', (err) => {
            if (err) {
              clearTimeout(timer);
              this.pending.delete(requestId);
              reject(new Error('Failed to send photo to local OCR worker.'));
            }
          });
        } catch (err) {
          clearTimeout(timer);
          this.pending.delete(requestId);
          reject(err instanceof Error ? err : new Error('Failed to write OCR request.'));
        }
      });
    };

    const next = this.tailPromise.then(run, run);
    const cleanup = () => {
      this.queuedCount = Math.max(0, this.queuedCount - 1);
    };
    this.tailPromise = next.then(cleanup, cleanup);
    return next;
  }

  shutdown(): void {
    this.teardownWorker('Local OCR worker stopped.');
  }
}

export const paddleOcrService = new LocalPaddleOcrService();
