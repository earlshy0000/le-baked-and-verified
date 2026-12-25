// flaky.categorize (04 §5.2): only for errors the rules left unknown.
import { z } from 'zod';
import { type Category, CATEGORY_DEFINITIONS } from '../../core/flaky/categorize.js';
import { trimStack } from './stack.js';

export const task = 'flaky.categorize';
export const version = 'v1';

const CATEGORIES = Object.keys(CATEGORY_DEFINITIONS) as [Category, ...Category[]];
export const schema = z.object({
  category: z.enum(CATEGORIES),
  confidence: z.enum(['low', 'medium', 'high']),
});
export type AiCategory = z.infer<typeof schema>;

/** The definitions are what got the local model to 6 of 6 (decisions.md "Category definitions"). */
export function system(): string {
  return [
    'You categorize failures of Playwright end-to-end tests. The categories:',
    ...Object.entries(CATEGORY_DEFINITIONS).map(([name, def]) => `- ${name}: ${def}`),
    'Use only the error given. If it fits none, answer "unknown" with confidence "low".',
    'Return JSON with: category, confidence.',
  ].join('\n');
}

export function buildUser(error: { message: string; stack: string | null }): string {
  const stack = trimStack(error.stack);
  return `Error message:\n${error.message}${stack === '' ? '' : `\n\nStack (top):\n${stack}`}`;
}
