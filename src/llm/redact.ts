// 04 §6: runs on every prompt before it reaches any provider (and before anything is cached).
declare const redacted: unique symbol;
/** Text that went through redact(); only runTask makes it, so a provider never gets raw text. */
export type Redacted = string & { readonly [redacted]: true };

export const MARKERS = [
  '<email>',
  '<jwt>',
  '<secret>',
  '<redacted>',
  '<phone>',
  '<number>',
  '<client-domain>',
];

// In order: tokens before the patterns that would eat part of them (a query string before the
// phone number inside it, an email before its domain).
const RULES: [RegExp, string][] = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<jwt>'],
  [/\b(Bearer\s+)[\w.~+/=-]+/gi, '$1<secret>'],
  [/((?:https?:\/\/|(?<![\w/])\/)[^\s?#"'<>]*)\?[^\s#"'<>)]+/g, '$1?<redacted>'],
  [
    /\b(password|passwd|pwd|secret|token|api[-_]?key)(["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi,
    '$1$2<secret>',
  ],
  // A key must contain a digit, so long identifiers (keyboardShortcutHandler…) stay.
  [/\b(?:sk|pk|api|key|token)[-_]?(?=[a-z]*\d)[a-z\d]{16,}\b/gi, '<secret>'],
  // The local part is at most 64 characters (RFC 5321); unbounded, this was quadratic on a long
  // run of word characters (1.9 s for 50,000).
  [/[\w.%+-]{1,64}@[a-z\d.-]+\.[a-z]{2,}/gi, '<email>'],
  [/(?<![\d+])(?:\+63[\s-]?|0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}(?!\d)/g, '<phone>'],
  [/(?<!\d)\d{12,}(?!\d)/g, '<number>'],
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redact(text: string, domains: readonly string[] = []): Redacted {
  let out = text;
  for (const [pattern, marker] of RULES) out = out.replace(pattern, marker);
  for (const d of domains) {
    out = out.replace(new RegExp(`(?<![\\w-])${escape(d)}(?![\\w-])`, 'gi'), '<client-domain>');
  }
  return out as Redacted;
}

const SUFFIX = '\n…[truncated]';

/**
 * Cuts redacted text to maxChars (plus a "[truncated]" line). A cut inside a marker drops the
 * marker's start, so the model never sees "<ema".
 */
export function truncate(text: Redacted, maxChars: number): Redacted {
  if (text.length <= maxChars) return text;
  let cut = text.slice(0, Math.max(0, maxChars));
  const lt = cut.lastIndexOf('<');
  if (lt >= 0 && MARKERS.some((m) => m.startsWith(cut.slice(lt)))) cut = cut.slice(0, lt);
  return (cut + SUFFIX) as Redacted;
}
