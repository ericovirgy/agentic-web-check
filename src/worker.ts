/** The isolated scan process started by `scanIsolated` (supervisor.ts). */
import { writeFileSync } from 'node:fs';
import { scan } from './scanner.js';
import type { ScanOptions } from './types.js';

const send = (message: object, then?: () => void) => {
  if (process.connected) process.send?.(message, undefined, undefined, then);
  else then?.();
};

// The supervisor is gone: exiting closes the browser.
process.on('disconnect', () => process.exit(3));

process.once('message', async (raw) => {
  const { options, resultFile } = raw as { options: ScanOptions; resultFile: string };
  try {
    const result = await scan({
      ...options,
      log: (message) => send({ type: 'log', message: message.slice(0, 2000) }),
    });
    writeFileSync(resultFile, JSON.stringify(result));
    send({ type: 'done' }, () => process.exit(0));
  } catch (e) {
    send({ type: 'error', message: String((e as Error).message ?? e) }, () => process.exit(1));
  }
});
