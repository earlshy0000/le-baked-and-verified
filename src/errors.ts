/** Expected, user-facing failure. The CLI prints message + hint and exits 1 (docs/decisions.md). */
export class BakeVerifyError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'BakeVerifyError';
  }
}
