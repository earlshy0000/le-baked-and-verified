/** 04 §5.1: the top of a stack, without node_modules frames. */
export function trimStack(stack: string | null, maxLines = 15): string {
  if (stack === null) return '';
  return stack
    .split('\n')
    .filter((line) => !line.includes('node_modules'))
    .slice(0, maxLines)
    .join('\n');
}
