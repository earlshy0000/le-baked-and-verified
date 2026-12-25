export async function load() {
  const lazy = await import('./helpers/lazy');
  return lazy.read();
}
