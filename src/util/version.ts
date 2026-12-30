import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** Version of the Playwright driver in use; recorded in results because snapshots depend on it. */
export function playwrightVersion(): string {
  try {
    return (require('playwright/package.json') as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

export function toolVersion(): string {
  try {
    return (require('../../package.json') as { version: string }).version;
  } catch {
    try {
      return (require('../package.json') as { version: string }).version;
    } catch {
      return '0.0.0';
    }
  }
}
