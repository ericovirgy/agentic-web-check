/**
 * The supervisor: limits, structured failures and clean-up of the whole process tree. Processes are
 * recognised by the private temporary directory, which appears in the environment or command line
 * of everything a scan starts. Linux only: the inspection reads /proc.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  defaultLimits,
  type IsolationOptions,
  ScanFailedError,
  scanIsolated,
} from '../../src/supervisor.js';
import type { ScanOptions } from '../../src/types.js';

const root = mkdtempSync(join(tmpdir(), 'awc-iso-'));
const previousTmp = process.env.TMPDIR;
let server: Server;
let site: string;
let scanTmp: string;
let n = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    // Keeps the scan busy until a limit is reached.
    if (req.url === '/slow') return void res.write('<!doctype html><title>slow</title>');
    res.end('<!doctype html><title>ok</title><main><h1>Hello</h1></main>');
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  site = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  scanTmp = join(root, `t${++n}`);
  mkdirSync(scanTmp);
  process.env.TMPDIR = scanTmp;
});
afterEach(() => {
  if (previousTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTmp;
});

const read = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** Processes that belong to a scan of this test. */
const leftovers = (dir = scanTmp) =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((name) =>
      `${read(`/proc/${name}/cmdline`)}\0${read(`/proc/${name}/environ`)}`.includes(`${dir}/awc-`),
    )
    // A zombie has neither, so everything listed is alive.
    .map((name) => `${name} ${read(`/proc/${name}/cmdline`).replaceAll('\0', ' ').slice(0, 80)}`);

const until = async (condition: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!condition() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return condition();
};

const options = (path = '/'): ScanOptions => ({
  url: `${site}${path}`,
  pages: 1,
  timeoutMs: 20_000,
  screenshots: false,
  browserPath: process.env.AWC_BROWSER_PATH,
});

const failure = async (scanOptions: ScanOptions, isolation: IsolationOptions) => {
  const error = await scanIsolated(scanOptions, isolation).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ScanFailedError);
  return (error as ScanFailedError).failure;
};

/** A stand-in worker that misbehaves in one way. */
const fake = (body: string) => {
  const file = join(scanTmp, 'worker.mjs');
  writeFileSync(
    file,
    `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('disconnect', () => process.exit(3));
process.once('message', async ({ resultFile }) => { ${body} });
`,
  );
  return { workerPath: file };
};

const ORPHAN = `spawn('sleep', ['300'], { detached: true, stdio: 'ignore' }).unref();`;

describe.skipIf(process.platform !== 'linux')('isolated scan', () => {
  it('returns the result and leaves no process or directory behind', async () => {
    const messages: string[] = [];
    const result = await scanIsolated({ ...options(), log: (m) => messages.push(m) });
    expect(result.checks.find((c) => c.id === 'page-load')?.status).toBe('pass');
    expect(messages.some((m) => m.startsWith('loading '))).toBe(true);
    expect(leftovers()).toEqual([]);
    expect(readdirSync(scanTmp)).toEqual([]);
  }, 90_000);

  it('keeps a time limit when an option is not a number', () => {
    const limits = defaultLimits({ url: site, pages: Number.NaN, timeoutMs: Number.NaN });
    expect(Number.isFinite(limits.maxDurationMs)).toBe(true);
  });

  it('passes an ordinary scan error on unchanged', async () => {
    await expect(scanIsolated({ ...options(), url: 'http://' })).rejects.toThrow('Invalid URL');
  }, 30_000);

  it('stops a scan that runs too long, browser included', async () => {
    const f = await failure(options('/slow'), { maxDurationMs: 4000 });
    expect(f.reason).toBe('timeout');
    expect(leftovers()).toEqual([]);
    expect(readdirSync(scanTmp)).toEqual([]);
  }, 60_000);

  it('stops a scan that uses too much memory, browser included', async () => {
    const f = await failure(options('/slow'), { maxMemoryMb: 150 });
    expect(f.reason).toBe('memory');
    expect(f.peakMemoryMb).toBeGreaterThan(150);
    expect(leftovers()).toEqual([]);
  }, 60_000);

  it.each([
    ['exits', 'process.exit(7);', 'crash'],
    ['is killed', "process.kill(process.pid, 'SIGKILL');", 'crash'],
    ['throws outside the scan', "setTimeout(() => { throw new Error('boom'); });", 'crash'],
    ['fills its heap', 'const a = []; for (;;) a.push(new Array(1e6).fill(a.length));', 'memory'],
    [
      'floods stderr',
      "const s = 'x'.repeat(1e6); for (;;) await new Promise((r) => process.stderr.write(s, r));",
      'output',
    ],
  ])(
    'a worker that %s gives a structured %s failure',
    async (_name, body, reason) => {
      const f = await failure(options(), { ...fake(body), maxMemoryMb: 256 });
      expect(f.reason).toBe(reason);
      expect(f.elapsedMs).toBeGreaterThan(0);
      expect(leftovers()).toEqual([]);
    },
    60_000,
  );

  it('stops a worker that burns CPU', async () => {
    const f = await failure(options(), { ...fake('for (;;);'), maxCpuSeconds: 1 });
    expect(f.reason).toBe('cpu');
    expect(leftovers()).toEqual([]);
  }, 30_000);

  it('refuses a result over the size limit', async () => {
    const body =
      "writeFileSync(resultFile, 'x'.repeat(2e6)); process.send({ type: 'done' }, () => process.exit(0));";
    const f = await failure(options(), { ...fake(body), maxResultBytes: 1e6 });
    expect(f.reason).toBe('output');
  }, 30_000);

  it('kills what the worker leaves behind, in other process groups too', async () => {
    // Long enough for the monitor to have seen the child before its parent is gone.
    const body = `${ORPHAN} setTimeout(() => process.exit(1), 1000);`;
    expect((await failure(options(), fake(body))).reason).toBe('crash');
    expect(leftovers()).toEqual([]);
  }, 30_000);

  /** A separate supervisor process, so that it can be signalled. */
  const supervisor = (scanOptions: ScanOptions, isolation: IsolationOptions) => {
    const script = join(scanTmp, 'supervisor.mts');
    writeFileSync(
      script,
      `import { scanIsolated } from ${JSON.stringify(pathToFileURL(resolve('src/supervisor.ts')).href)};
await scanIsolated(${JSON.stringify(scanOptions)}, ${JSON.stringify(isolation)});
`,
    );
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    return spawn(process.execPath, ['--import', loader, script], { stdio: 'ignore' });
  };

  it('a terminated supervisor takes the whole tree with it', async () => {
    const child = supervisor(options(), fake(`${ORPHAN} setInterval(() => {}, 1000);`));
    expect(await until(() => leftovers().some((p) => p.includes('sleep')))).toBe(true);
    await new Promise((r) => setTimeout(r, 1000));
    const ended = new Promise<NodeJS.Signals | null>((r) => child.once('exit', (_c, s) => r(s)));
    child.kill('SIGTERM');
    expect(await ended).toBe('SIGTERM');
    expect(await until(() => leftovers().length === 0)).toBe(true);
  }, 60_000);

  it('a killed supervisor does not leave the worker or the browser running', async () => {
    const child = supervisor(options('/slow'), {});
    expect(await until(() => leftovers().some((p) => /chrom|headless/i.test(p)))).toBe(true);
    child.kill('SIGKILL');
    expect(await until(() => leftovers().length === 0)).toBe(true);
  }, 60_000);
});
