/**
 * Every process a scan worker started: Chromium runs in its own process group and survives its
 * parent in some failures, so members are remembered from the moment they are first seen.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

interface Proc {
  pid: number;
  ppid: number;
  pgrp: number;
  zombie: boolean;
  /** Distinguishes a process from a later one with the same pid. */
  started: string;
  cpuSeconds: number;
  /** Read on demand. */
  rssBytes: () => number;
}

export interface TreeUsage {
  rssBytes: number;
  cpuSeconds: number;
}

const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    // The process ended between listing and reading.
    return '';
  }
};

function fromProc(): Proc[] {
  const out: Proc[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const stat = read(`/proc/${name}/stat`);
    if (!stat) continue;
    // The command name is in parentheses and may itself contain spaces or parentheses.
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    out.push({
      pid: Number(name),
      ppid: Number(f[1]),
      pgrp: Number(f[2]),
      zombie: f[0] === 'Z',
      started: f[19] ?? '',
      // USER_HZ is 100 on every architecture Linux exposes to user space.
      cpuSeconds: (Number(f[11]) + Number(f[12])) / 100,
      rssBytes: () =>
        1024 * Number(/^VmRSS:\s+(\d+)/m.exec(read(`/proc/${name}/status`))?.[1] ?? 0),
    });
  }
  return out;
}

/** macOS and the BSDs. */
function fromPs(): Proc[] {
  const text = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,state=,rss=,time=,lstart='], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return text
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((f) => f.length >= 6)
    .map(([pid, ppid, pgrp, state, rss, time = '', ...start]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      pgrp: Number(pgrp),
      zombie: state?.startsWith('Z') ?? false,
      // To the second, the last columns: "Thu Dec 31 16:00:00 2026".
      started: start.join(' '),
      cpuSeconds: time.split(/[:-]/).reduce((total, part) => total * 60 + Number(part), 0),
      rssBytes: () => 1024 * Number(rss),
    }));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ProcessTree {
  private readonly known = new Map<number, string | undefined>();
  private readonly groups = new Set<number>();
  private readonly cpu = new Map<string, number>();
  private ownGroup: number | undefined;

  /** `root` must lead its own process group (spawned detached). */
  constructor(private readonly root: number) {
    this.known.set(root, undefined);
    this.groups.add(root);
  }

  /** Live members right now. Empty on Windows, where only `killSync` works. */
  private members(): Proc[] {
    if (process.platform === 'win32') return [];
    const all = process.platform === 'linux' ? fromProc() : fromPs();
    this.ownGroup ??= all.find((p) => p.pid === process.pid)?.pgrp;
    // An empty group id can be given to an unrelated process: forget it.
    for (const group of this.groups)
      if (!all.some((p) => p.pgrp === group)) this.groups.delete(group);
    const found = new Map<number, Proc>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of all) {
        if (found.has(p.pid) || p.pid === process.pid) continue;
        const seen = this.known.has(p.pid);
        const same = seen && (this.known.get(p.pid) ?? p.started) === p.started;
        if (!same && !found.has(p.ppid) && !this.groups.has(p.pgrp)) continue;
        found.set(p.pid, p);
        this.known.set(p.pid, p.started);
        if (p.pgrp !== this.ownGroup) this.groups.add(p.pgrp);
        grew = true;
      }
    }
    return [...found.values()].filter((p) => !p.zombie);
  }

  sample(): TreeUsage {
    let rssBytes = 0;
    for (const p of this.members()) {
      rssBytes += p.rssBytes();
      this.cpu.set(`${p.pid}:${p.started}`, p.cpuSeconds);
    }
    let cpuSeconds = 0;
    for (const seconds of this.cpu.values()) cpuSeconds += seconds;
    return { rssBytes, cpuSeconds };
  }

  /** One pass; usable from a process exit handler. Returns how many processes were signalled. */
  killSync(): number {
    if (process.platform === 'win32') {
      try {
        execFileSync('taskkill', ['/PID', String(this.root), '/T', '/F'], { stdio: 'ignore' });
      } catch {
        // Already gone.
      }
      return 0;
    }
    const alive = this.members();
    for (const p of alive) {
      try {
        process.kill(p.pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
    return alive.length;
  }

  /** Kill until nothing is left (a member may fork while the others are being killed). */
  async kill(): Promise<void> {
    for (let attempt = 0; attempt < 40 && this.killSync() > 0; attempt++) await sleep(50);
  }
}
