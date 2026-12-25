/**
 * 04 §1: AI never changes a number or a tier. Its output goes in a separate `ai` field next to
 * the computed values, which are copied as they are.
 */
export function withAi<T extends object, A>(computed: T, ai: A): T & { ai: A } {
  if ('ai' in computed) throw new Error('computed value already has an ai field');
  return { ...computed, ai };
}
