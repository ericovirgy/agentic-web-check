/** Remove ANSI/OSC escape sequences and C0/C1 control characters (keeps tab and newline when asked). */
export function stripControl(s: string, keepNewlines = false): string {
  const esc = String.fromCharCode(27);
  let out = s.split(`${esc}[`).join('').split(`${esc}]`).join('');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional sanitiser
  out = out.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
  if (!keepNewlines) out = out.replace(/[\r\n\t]+/g, ' ');
  return out;
}

/**
 * Make a string safe inside a markdown table cell or a single line of a GitHub comment.
 * `keepAddresses` is for the operator's own URL, which stays clickable.
 */
export function markdownCell(s: string, { keepAddresses = false } = {}): string {
  const text = stripControl(s)
    // An entity such as &#64; would come back as the character escaped below.
    .replace(/&/g, '&amp;')
    // Brackets would turn page text (a URL path keeps them) into a link or an image.
    .replace(/[\\[\]]/g, '\\$&')
    .replace(/\|/g, '\\|')
    .replace(/@/g, '@\u200b')
    .replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'));
  if (keepAddresses) return text;
  // GitHub turns bare addresses and issue references into links by itself.
  return text
    .replace(/:\/\//g, ':\u200b//')
    .replace(/www\./gi, (m) => `${m.slice(0, 3)}\u200b.`)
    .replace(/#/g, '#\u200b')
    .replace(/\bGH-(?=\d)/gi, '$&\u200b');
}

/** Redact secret-looking tokens from free text (provider error bodies, notes). */
export function redactSecrets(s: string): string {
  return s.replace(
    /\b(sk-[A-Za-z0-9_-]{8,}|sk_live_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[0-9A-Za-z-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,})/g,
    '[redacted]',
  );
}
