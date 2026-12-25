// 04 §1 and §7.3: AI text never contradicts a computed value; evidence must come from the input.
import { fixed } from '../core/report/format.js';
import type { Tier } from '../core/risk/types.js';
import type { RootCause } from './tasks/flaky-root-cause.js';

/** The computed values an answer about one test may restate. */
export interface Computed {
  tier: Tier | null;
  flakeRate: number;
  wilson: number;
  flakyRuns: number;
  runs: number;
}

const TIER = /\bP[0-3]\b/g;
const PERCENT = /(\d+(?:\.\d+)?)\s*%/g;
// "9/60" anywhere, "9 of 60 runs" only with "runs": "1 of 3 errors" is not a run count.
const COUNTS = [/\b(\d+)\s*\/\s*(\d+)\b/g, /\b(\d+)\s+(?:out\s+)?of\s+(\d+)\s+runs?\b/gi];

const counts = (text: string) =>
  COUNTS.flatMap((re) => [...text.matchAll(re)].map((m) => `${m[1] ?? ''}/${m[2] ?? ''}`));

/**
 * Why the text contradicts a computed value, or null (decisions.md "AI contradiction check"):
 * a tier other than the computed one, a percentage that is neither a computed rate (at the
 * precision written) nor in the input, or a k/n count that is neither the computed flaky/runs
 * nor in the input. Other numbers ("raise the timeout to 60000") are allowed.
 */
export function contradiction(text: string, prompt: string, c: Computed): string | null {
  for (const [named] of text.matchAll(TIER)) {
    if (named !== c.tier) return `tier ${named} is not the computed tier ${c.tier ?? 'none'}`;
  }
  const inputPercents = new Set([...prompt.matchAll(PERCENT)].map((m) => Number(m[1])));
  for (const m of text.matchAll(PERCENT)) {
    const written = m[1] ?? '';
    const decimals = written.split('.')[1]?.length ?? 0;
    const rates = [c.flakeRate, c.wilson].map((r) => fixed(r * 100, decimals));
    if (rates.includes(fixed(Number(written), decimals)) || inputPercents.has(Number(written)))
      continue;
    return `rate ${written}% does not match the computed rate ${fixed(c.flakeRate * 100, 1)}%`;
  }
  const allowed = new Set([`${String(c.flakyRuns)}/${String(c.runs)}`, ...counts(prompt)]);
  const stray = counts(text).find((k) => !allowed.has(k));
  return stray === undefined
    ? null
    : `count ${stray} does not match the computed ${String(c.flakyRuns)}/${String(c.runs)}`;
}

/**
 * Drops an answer whose explanation or fix contradicts a computed value; downgrades it to low
 * confidence when no evidence quote is in the input (04 §7.3).
 */
export function groundRootCause(
  answer: RootCause,
  prompt: string,
  computed: Computed,
): { ok: true; answer: RootCause } | { ok: false; reason: string } {
  const reason =
    contradiction(answer.explanation, prompt, computed) ??
    contradiction(answer.suggestedFix, prompt, computed);
  if (reason !== null) return { ok: false, reason };
  const lower = prompt.toLowerCase();
  const grounded = answer.evidence.some((e) => e.trim() !== '' && lower.includes(e.toLowerCase()));
  return { ok: true, answer: grounded ? answer : { ...answer, confidence: 'low' } };
}

// A number not glued to a letter, digit or dot: "P0" and "v2" are not numbers.
const NUMBER = /(?<![A-Za-z\d.])\d+(?:\.\d+)?/g;
const BEFORE_FLOOR = /\b(?:alone|would|otherwise|raised|lifted|floor)\b/i;
/** The sentence around index i; "7.05" is not a sentence end. */
const sentenceAt = (text: string, i: number) => {
  const ends = [...text.matchAll(/[.;](?=\s|$)/g)].map((m) => m.index);
  const start = Math.max(-1, ...ends.filter((e) => e < i)) + 1;
  return text.slice(start, ends.find((e) => e >= i) ?? text.length);
};

// "is P1", "a P1 feature", "tier P1", "be P3": the text says which tier the feature has.
const TIER_CLAIM = /\b(?:is|as|an?|tier|be|becomes?|stays?|rated)\s+(P[0-3])\b/gi;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const RATIO = /(?<![\d.])(\d+)\s*\/\s*(\d+)(?![\d.])/g;
const DIMENSIONS = [
  'revenue',
  'usersAffected',
  'dataIntegrity',
  'regulatory',
  'reputation',
  'churn',
  'defectHistory',
  'complexity',
  'coverageGap',
] as const;
// "churn 4", "churn: 4", "users affected of 4", "coverageGap=3": the number right after the name.
// "revenue 5/5" and "revenue 5 out of 5" are that rating on its 1-5 scale, not a k/n count.
const DIMENSION_VALUE = DIMENSIONS.map((d) => {
  const head = `\\b${d.replace(/[A-Z]/g, (c) => `\\s*${c}`)}\\s*(?:[:=(]\\s*|\\s+(?:of|at|is|rated)\\s+)?(\\d+(?:\\.\\d+)?)`;
  return {
    d,
    re: new RegExp(`${head}(?![\\d.])`, 'gi'),
    rating: new RegExp(`${head}(?:\\s*\\/\\s*5|\\s+out\\s+of\\s+5)(?![\\d.])`, 'gi'),
  };
});

/**
 * Why rationale or summary text is not grounded in its prompt, or null (04 §7.3, decisions.md
 * "AI grounding for text"): a number the prompt does not have at the precision written, a tier
 * the prompt does not name, a claim of a tier other than the computed one, or another feature.
 */
export function ungrounded(
  text: string,
  prompt: string,
  c: { tier: Tier | null; otherNames: readonly string[]; floorFrom?: Tier },
): string | null {
  const inputTiers = new Set([...prompt.matchAll(TIER)].map((m) => m[0]));
  for (const [named] of text.matchAll(TIER)) {
    if (!inputTiers.has(named)) return `tier ${named} is not in the input`;
  }
  if (c.tier !== null) {
    for (const m of text.matchAll(TIER_CLAIM)) {
      const claimed = (m[1] ?? '').toUpperCase();
      if (claimed === c.tier) continue;
      // The tier the safety floor raised from, in a sentence that says why it is not the tier.
      if (claimed === c.floorFrom && BEFORE_FLOOR.test(sentenceAt(text, m.index))) continue;
      return `tier ${claimed} is not the computed tier ${c.tier}`;
    }
  }
  // Checked ratings are taken out before the k/n and number checks (Earl, 2026-12-24).
  let rest = text;
  for (const { d, re, rating } of DIMENSION_VALUE) {
    const values = new Set([...prompt.matchAll(re)].map((m) => Number(m[1])));
    if (values.size === 0) continue;
    for (const m of text.matchAll(re)) {
      if (!values.has(Number(m[1])))
        return `${d} ${m[1] ?? ''} is not the input value ${[...values].join(' or ')}`;
    }
    rest = rest.replace(rating, ' ');
  }
  const inputRatios = new Set(
    [...prompt.matchAll(RATIO)].map((m) => `${m[1] ?? ''}/${m[2] ?? ''}`),
  );
  for (const m of rest.matchAll(RATIO)) {
    const ratio = `${m[1] ?? ''}/${m[2] ?? ''}`;
    if (!inputRatios.has(ratio)) return `ratio ${ratio} is not in the input`;
  }
  const inputNumbers = [...prompt.matchAll(NUMBER)].map((m) => Number(m[0]));
  for (const [written] of rest.matchAll(NUMBER)) {
    const decimals = written.split('.')[1]?.length ?? 0;
    const want = fixed(Number(written), decimals);
    if (!inputNumbers.some((n) => fixed(n, decimals) === want)) {
      return `number ${written} is not in the input`;
    }
  }
  for (const name of c.otherNames) {
    if (new RegExp(`\\b${escapeRe(name)}\\b`, 'i').test(text))
      return `names another feature: ${name}`;
  }
  return null;
}

/**
 * Summary bullets one by one (decisions A5): each must pass ungrounded(), and a bullet that names
 * exactly one feature (by name or id) may claim only that feature's tier.
 */
// Only the P0/P1 gaps are critical (Earl, 2026-12-25); "not critical" is fine.
const ALARM = /(?<!\bnot\s)\b(critical|urgent)\b/i;

export function groundSummary(
  bullets: readonly string[],
  prompt: string,
  features: readonly { id: string; name: string; tier: Tier }[],
): { kept: string[]; dropped: { bullet: string; reason: string }[] } {
  const kept: string[] = [];
  const dropped: { bullet: string; reason: string }[] = [];
  for (const bullet of bullets) {
    const named = features.filter((f) =>
      [f.name, f.id].some((n) => new RegExp(`\\b${escapeRe(n)}\\b`, 'i').test(bullet)),
    );
    const tier = named.length === 1 ? (named[0]?.tier ?? null) : null;
    const alarm = tier === 'P2' || tier === 'P3' ? ALARM.exec(bullet) : null;
    const reason = alarm
      ? `calls a ${tier ?? ''} feature ${(alarm[1] ?? '').toLowerCase()}`
      : ungrounded(bullet, prompt, { tier, otherNames: [] });
    if (reason === null) kept.push(bullet);
    else dropped.push({ bullet, reason });
  }
  return { kept, dropped };
}
