/**
 * Runs a scan in a separate worker process and bounds what it may use. A hostile page can exhaust
 * the memory or CPU of the process that reads it; the supervisor outlives that, kills the whole
 * process tree (worker, guard proxy, Chromium) and reports a structured failure.
 *
 * This is resource isolation, not a security sandbox: the worker has the rights of the user.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ProcessTree } from './process-tree.js';
import type { ScanOptions, ScanResult } from './types.js';

export interface IsolationLimits {
  /** Wall-clock time for the whole scan. */
  maxDurationMs: number;
  /** Resident memory of the worker and everything it started, added up. */
  maxMemoryMb: number;
  /** CPU time of the worker and everything it started, added up. */
  maxCpuSeconds: number;
  /** Size of the result document. */
  maxResultBytes: number;
}

export type ScanFailureReason = 'timeout' | 'memory' | 'cpu' | 'output' | 'crash';

export interface ScanFailure {
  reason: ScanFailureReason;
  message: string;
  elapsedMs: number;
  exitCode: number | null;
  signal: string | null;
  peakMemoryMb: number;
  cpuSeconds: number;
}

/** The scan did not produce a result: the worker crashed or passed a limit. */
export class ScanFailedError extends Error {
  constructor(readonly failure: ScanFailure) {
    super(`scan failed (${failure.reason}): ${failure.message}`);
    this.name = 'ScanFailedError';
  }
}

export interface IsolationOptions extends Partial<IsolationLimits> {
  /** Worker script; only tests replace it. */
  workerPath?: string;
}

/** Most of the worker's standard error that is accepted before it is killed. */
const MAX_STDERR_BYTES = 4 * 1024 * 1024;
const MAX_LOG_MESSAGES = 10_000;
const SAMPLE_MS = 200;
/** Time to exit after the result was delivered. */
const EXIT_GRACE_MS = 10_000;

export function defaultLimits(options: ScanOptions): IsolationLimits {
  // A value that is not a number must not turn a limit into NaN, which nothing exceeds.
  const finite = (n: number | undefined, fallback: number) =>
    n !== undefined && Number.isFinite(n) && n >= 0 ? n : fallback;
  const timeout = finite(options.timeoutMs, 30_000);
  const taskMs = Math.max(60_000, timeout * 4) + timeout * 3;
  return {
    maxDurationMs:
      300_000 + finite(options.pages, 3) * timeout * 4 + (options.tasks?.length ?? 0) * taskMs,
    maxMemoryMb: 4096,
    maxCpuSeconds: 900,
    maxResultBytes: 32 * 1024 * 1024,
  };
}

function defaultWorker(): { path: string; execArgv: string[] } {
  // Run from source (tsx, vitest) the worker is TypeScript and needs the same loader.
  const source = import.meta.url.endsWith('.ts');
  return {
    path: fileURLToPath(new URL(source ? './worker.ts' : './worker.js', import.meta.url)),
    execArgv: source
      ? ['--import', pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href]
      : [],
  };
}

type WorkerMessage =
  | { type: 'log'; message: string }
  | { type: 'done' }
  | { type: 'error'; message: string };

export async function scanIsolated(
  options: ScanOptions,
  isolation: IsolationOptions = {},
): Promise<ScanResult> {
  const { workerPath, ...overrides } = isolation;
  const limits = defaultLimits(options);
  for (const key of Object.keys(limits) as (keyof IsolationLimits)[]) {
    const value = overrides[key];
    if (value !== undefined && value > 0) limits[key] = value;
  }
  const { log, ...forwarded } = options;
  const worker = workerPath ? { path: workerPath, execArgv: [] } : defaultWorker();
  // Browser profile, downloads and the result all live here and are removed with it.
  const dir = mkdtempSync(join(tmpdir(), 'awc-'));
  const resultFile = join(dir, 'result.json');
  const started = Date.now();

  const child = spawn(
    process.execPath,
    [
      `--max-old-space-size=${Math.min(2048, Math.max(64, Math.floor(limits.maxMemoryMb)))}`,
      ...worker.execArgv,
      worker.path,
    ],
    {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      detached: process.platform !== 'win32',
      env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir },
    },
  );
  const tree = child.pid === undefined ? undefined : new ProcessTree(child.pid);

  let finished = false;
  let workerError: string | undefined;
  let tripped: { reason: ScanFailureReason; message: string } | undefined;
  let peakRss = 0;
  let cpuSeconds = 0;
  let stderr = '';
  let stderrBytes = 0;
  let logged = 0;
  let grace: NodeJS.Timeout | undefined;

  const trip = (reason: ScanFailureReason, message: string) => {
    if (tripped) return;
    tripped = { reason, message };
    void tree?.kill();
  };

  const monitor = setInterval(() => {
    if (Date.now() - started > limits.maxDurationMs)
      return trip('timeout', `the scan ran longer than ${limits.maxDurationMs} ms`);
    if (!tree) return;
    const usage = tree.sample();
    peakRss = Math.max(peakRss, usage.rssBytes);
    cpuSeconds = usage.cpuSeconds;
    if (usage.rssBytes > limits.maxMemoryMb * 1024 * 1024)
      trip('memory', `the scan used more than ${limits.maxMemoryMb} MiB of memory`);
    else if (usage.cpuSeconds > limits.maxCpuSeconds)
      trip('cpu', `the scan used more than ${limits.maxCpuSeconds} s of CPU time`);
  }, SAMPLE_MS);

  child.on('message', (raw) => {
    const message = raw as WorkerMessage;
    if (message?.type === 'log') {
      if (++logged <= MAX_LOG_MESSAGES) log?.(String(message.message));
    } else if (message?.type === 'error') {
      workerError = String(message.message);
    } else if (message?.type === 'done') {
      finished = true;
      grace = setTimeout(() => void tree?.kill(), EXIT_GRACE_MS);
    }
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBytes += chunk.length;
    stderr = (stderr + chunk.toString('utf8')).slice(-8192);
    if (stderrBytes > MAX_STDERR_BYTES) trip('output', 'the worker wrote too much to stderr');
  });

  // An interrupted supervisor must not leave the browser behind.
  const cleanUp = () => {
    tree?.killSync();
    rmSync(dir, { recursive: true, force: true });
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const onSignal = (signal: NodeJS.Signals) => {
    cleanUp();
    for (const s of signals) process.removeListener(s, onSignal);
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  for (const s of signals) process.on(s, onSignal);
  process.on('exit', cleanUp);

  try {
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve({ code, signal }));
      },
    );
    child.send({ options: forwarded, resultFile }, () => {});
    const { code, signal } = await exit;
    // Whatever the outcome, nothing the worker started stays behind.
    await tree?.kill();
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 2000).unref())]);

    const fail = (reason: ScanFailureReason, message: string) =>
      new ScanFailedError({
        reason,
        message,
        elapsedMs: Date.now() - started,
        exitCode: code,
        signal,
        peakMemoryMb: Math.round(peakRss / 1024 / 1024),
        cpuSeconds: Math.round(cpuSeconds),
      });
    if (tripped) throw fail(tripped.reason, tripped.message);
    if (workerError !== undefined) throw new Error(workerError);
    if (!finished) {
      if (/heap out of memory/i.test(stderr))
        throw fail('memory', 'the worker ran out of JavaScript heap');
      const last = stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      throw fail(
        'crash',
        `the worker ended without a result (${signal ?? `exit code ${code}`})${last ? `: ${last}` : ''}`,
      );
    }
    const size = statSync(resultFile).size;
    if (size > limits.maxResultBytes)
      throw fail('output', `the result is ${size} bytes, over ${limits.maxResultBytes}`);
    return JSON.parse(readFileSync(resultFile, 'utf8')) as ScanResult;
  } finally {
    clearInterval(monitor);
    clearTimeout(grace);
    for (const s of signals) process.removeListener(s, onSignal);
    process.removeListener('exit', cleanUp);
    cleanUp();
  }
}
