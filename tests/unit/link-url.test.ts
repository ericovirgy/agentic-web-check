import { describe, expect, it } from 'vitest';
import { buildSnapshot, canonicalLinkUrl } from '../../src/browser/snapshot.js';

const BASE = 'http://127.0.0.1:4319/index.html';

/**
 * Pairs captured from page.ariaSnapshotJSON({ mode: 'ai' }) on the same page (BASE) with
 * Playwright 1.63.0 (raw href) and 1.66.1 (document-relative). Both must canonicalise equally.
 */
const PLAYWRIGHT_PAIRS: [string, string, string][] = [
  ['index.html', '', '/index.html'],
  ['index.html#account', '#account', '/index.html#account'],
  ['delete?confirm=1', '/delete?confirm=1', '/delete?confirm=1'],
  ['rel/x', '/rel/x', '/rel/x'],
  ['./', '/', '/'],
  ['', '', '/index.html'],
  ['https://other.example/p', 'https://other.example/p', 'https://other.example/p'],
];

describe('canonicalLinkUrl', () => {
  it.each(PLAYWRIGHT_PAIRS)('%j (1.63) and %j (1.66) both become %j', (v163, v166, expected) => {
    expect(canonicalLinkUrl(v163, BASE)).toBe(expected);
    expect(canonicalLinkUrl(v166, BASE)).toBe(expected);
  });

  it('treats a bare # as a placeholder even when the page URL has a fragment', () => {
    const withFragment = 'http://127.0.0.1:4319/navq.html#top';
    expect(canonicalLinkUrl('#', withFragment)).toBe('#');
    // Playwright 1.66 reports href="#" as "<page>#" (observed: http://127.0.0.1:4322/links.html#)
    expect(canonicalLinkUrl('http://127.0.0.1:4319/navq.html#', withFragment)).toBe('#');
    expect(canonicalLinkUrl('http://127.0.0.1:4319/navq.html#top#', withFragment)).toBe('#');
    // a link to another page with an empty fragment is a real link
    expect(canonicalLinkUrl('http://127.0.0.1:4319/other.html#', withFragment)).toBe('/other.html');
  });

  it('never returns a same-origin path that could be read as protocol-relative', () => {
    for (const hostile of ['/.//evil.example/x', '/..//evil.example/x', '/a/..//evil.example/x']) {
      const out = canonicalLinkUrl(hostile, BASE) as string;
      expect(out.startsWith('//')).toBe(false);
      expect(new URL(out, BASE).origin).toBe('http://127.0.0.1:4319');
    }
    expect(canonicalLinkUrl('//evil.example/x', BASE)).toBe('http://evil.example/x');
  });

  it('keeps placeholders and non-http references literal', () => {
    expect(canonicalLinkUrl('#', BASE)).toBe('#');
    expect(canonicalLinkUrl('javascript:void(0)', BASE)).toBe('javascript:void(0)');
    expect(canonicalLinkUrl('mailto:a@example.test', BASE)).toBe('mailto:a@example.test');
    expect(canonicalLinkUrl(undefined, BASE)).toBeUndefined();
  });

  it('returns the raw value when there is no usable base URL', () => {
    expect(canonicalLinkUrl('index.html', undefined)).toBe('index.html');
    expect(canonicalLinkUrl('index.html', 'about:blank')).toBe('index.html');
  });
});

describe('buildSnapshot link urls', () => {
  const nav = (url: string) => [
    {
      role: 'navigation',
      ref: 'e1',
      children: [{ role: 'link', name: 'Home', ref: 'e2', url }],
    },
  ];

  it('gives a link to the current page the same url under both Playwright forms', () => {
    const a = buildSnapshot(nav('index.html'), '', BASE).nodes.find((n) => n.role === 'link');
    const b = buildSnapshot(nav(''), '', BASE).nodes.find((n) => n.role === 'link');
    expect(a?.url).toBe('/index.html');
    expect(b?.url).toBe('/index.html');
  });

  it('leaves urls untouched when no base URL is given', () => {
    const n = buildSnapshot(nav(''), '').nodes.find((x) => x.role === 'link');
    expect(n?.url).toBe('');
  });
});
