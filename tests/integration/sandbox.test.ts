/**
 * The Chromium sandbox is on unless the operator turns it off. What counts is what the kernel says
 * about the renderer, not the launch option, so these tests read /proc (Linux only).
 */
import { chmodSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, describe, expect, it } from 'vitest';
import { type BrowserSession, launchBrowser } from '../../src/browser/session.js';

const dir = mkdtempSync(join(tmpdir(), 'awc-sandbox-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A browser executable that adds `flags` behind the scanner's back. */
function wrapper(name: string, flags: string): string {
  const file = join(dir, name);
  const real = process.env.AWC_BROWSER_PATH ?? chromium.executablePath();
  writeFileSync(file, `#!/bin/sh\nexec "${real}" ${flags} "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

async function renderer(session: BrowserSession) {
  const page = await session.newPage();
  await page.goto('data:text/html,<p>x</p>');
  const cdp = await session.browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const pidOf = (type: string) => processInfo.find((p) => p.type === type)?.id as number;
  const pid = pidOf('renderer');
  const main = pidOf('browser');
  const ns = (id: number, kind: string) => readlinkSync(`/proc/${id}/ns/${kind}`);
  return {
    seccomp: /^Seccomp:\s+(\d)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1],
    noSandboxFlag: readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('--no-sandbox'),
    isolated: ['user', 'pid', 'net'].filter((kind) => ns(pid, kind) !== ns(main, kind)),
  };
}

const launch = (options: { browserPath?: string; unsafeNoSandbox?: boolean } = {}) =>
  launchBrowser({
    version: 'test',
    browserPath: process.env.AWC_BROWSER_PATH,
    ...options,
  });

describe.runIf(process.platform === 'linux')('the Chromium sandbox', () => {
  it('is on by default: the renderer has a seccomp filter and its own namespaces', async () => {
    const session = await launch();
    try {
      expect(await renderer(session)).toEqual({
        seccomp: '2',
        noSandboxFlag: false,
        isolated: ['user', 'pid', 'net'],
      });
    } finally {
      await session.close();
    }
  }, 60_000);

  it('is off only on request, and /proc then says so', async () => {
    const session = await launch({ unsafeNoSandbox: true });
    try {
      expect(await renderer(session)).toEqual({
        seccomp: '0',
        noSandboxFlag: true,
        isolated: [],
      });
    } finally {
      await session.close();
    }
  }, 60_000);

  it.each([
    ['a wrapper that adds --no-sandbox', '--no-sandbox'],
    ['a wrapper that removes the seccomp filter', '--disable-seccomp-filter-sandbox'],
    ['no usable sandbox mechanism', '--disable-namespace-sandbox --disable-setuid-sandbox'],
  ])(
    'does not start with %s',
    async (_name, flags) => {
      const browserPath = wrapper(flags.split(' ')[0] as string, flags);
      await expect(launch({ browserPath })).rejects.toThrow(
        /cannot be run with a working sandbox[\s\S]*--unsafe-no-sandbox/,
      );
    },
    60_000,
  );
});
