import { describe, expect, it } from 'vitest';
import { MARKERS, redact, truncate } from '../../src/llm/redact.js';

// Synthetic values only: none of these belong to a real person or account.
const r = (s: string, domains: string[] = []) => redact(s, domains) as string;

describe('redact: replaces', () => {
  it.each([
    ['emails', 'user naruto.uzumaki+qa@example.org not found', 'user <email> not found'],
    [
      'JWTs',
      'auth eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZW1vIn0.c2lnbmF0dXJlLWRlbW8 expired',
      'auth <jwt> expired',
    ],
    [
      'Bearer tokens, short ones too',
      'Authorization: Bearer abc.DEF-123',
      'Authorization: Bearer <secret>',
    ],
    ['sk-style keys', 'key sk-demo1234567890abcdefXYZ rejected', 'key <secret> rejected'],
    ['api_ keys', 'header x api_A1b2C3d4E5f6G7h8I9 sent', 'header x <secret> sent'],
    ['token= pairs', 'login failed: token=abc123; retry', 'login failed: token=<secret>; retry'],
    ['password: pairs', '{"password": "hunter2"}', '{"password": "<secret>"}'],
    ['secret= pairs, any case', 'SECRET=shh', 'SECRET=<secret>'],
    [
      'URL query strings, keeping the path',
      'GET https://shop.example.test/cart?session=9f8e&user=goku failed',
      'GET https://shop.example.test/cart?<redacted> failed',
    ],
    [
      'query strings on bare paths',
      '← 503 POST /api/cart?msisdn=x&otp=1',
      '← 503 POST /api/cart?<redacted>',
    ],
    ['PH mobile numbers, 09 form', 'number 09171234567 blocked', 'number <phone> blocked'],
    ['PH mobile numbers, +63 form', 'sent to +639171234567.', 'sent to <phone>.'],
    [
      'PH mobile numbers with spaces or dashes',
      'call +63 917 123 4567 or 0917-123-4567',
      'call <phone> or <phone>',
    ],
    ['digit runs of 12 or more', 'card 4111111111111111 declined', 'card <number> declined'],
    ['13-digit epoch milliseconds too (accepted)', 'at 1766300000000', 'at <number>'],
  ])('%s', (_name, input, expected) => {
    expect(r(input)).toBe(expected);
  });

  it('client domains from project.redactDomains, any case, subdomains kept', () => {
    expect(
      r('net::ERR_NAME_NOT_RESOLVED at https://Shop.Acme-Demo.test/home', ['acme-demo.test']),
    ).toBe('net::ERR_NAME_NOT_RESOLVED at https://Shop.<client-domain>/home');
  });

  it('escapes regex characters in client domains', () => {
    expect(r('acmeXdemo.test and acme.demo.test', ['acme.demo.test'])).toBe(
      'acmeXdemo.test and <client-domain>',
    );
  });

  it('an email at a client domain is an email', () => {
    expect(r('from sakura@acme-demo.test', ['acme-demo.test'])).toBe('from <email>');
  });
});

describe('redact: speed', () => {
  // An error can carry a long base64 blob or token; the email pattern used to be quadratic on a
  // long run of word characters (1.9 s for 50,000). Results only, never elapsed time: a
  // quadratic regression on 200,000 characters still hits the test timeout.
  it('handles a long run of word characters', () => {
    expect(r('x'.repeat(200_000))).toBe('x'.repeat(200_000));
    expect(r(`${'x'.repeat(200_000)} sakura@example.org`)).toBe(`${'x'.repeat(200_000)} <email>`);
  });

  it('still finds an email with the longest valid local part (64 characters)', () => {
    expect(r(`to ${'a'.repeat(64)}@example.org`)).toBe('to <email>');
  });
});

describe('redact: leaves alone', () => {
  it.each([
    'Error: expect(received).toBe(expected)\nExpected: 200\nReceived: 503',
    'net::ERR_CONNECTION_REFUSED at http://localhost:3000/cart',
    'at tests/checkout/payment.spec.ts:42:17',
    'Test timeout of 30000ms exceeded.',
    "locator.click: getByTestId('api-submit-button') strict mode violation",
    'keyboardShortcutHandlerWidget is not visible',
    'tokenizer: unexpected end of input',
    'Is the cart empty? yes',
    'order 12345678901 (11 digits)',
  ])('%s', (input) => {
    expect(r(input)).toBe(input);
  });
});

describe('truncate', () => {
  it('keeps short text as is', () => {
    expect(truncate(redact('short'), 10) as string).toBe('short');
  });

  it('cuts long text and says so', () => {
    expect(truncate(redact('abcdefghij'), 4) as string).toBe('abcd\n…[truncated]');
  });

  // Redaction runs on the whole text, then trimming: trimming first could cut a secret below the
  // length its pattern needs (sk-demo12…) and let the rest through.
  it('never leaves part of a secret or a broken marker, at any cut point', () => {
    const secrets = [
      'naruto.uzumaki@example.org',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZW1vIn0.c2lnbmF0dXJlLWRlbW8',
      'sk-demo1234567890abcdefXYZ',
      '+639171234567',
      '4111111111111111',
      'session=9f8e7d6c5b4a',
    ];
    const raw = `POST https://shop.acme-demo.test/pay?${secrets[5] ?? ''} by ${secrets[0] ?? ''} with ${secrets[1] ?? ''} key ${secrets[2] ?? ''} phone ${secrets[3] ?? ''} card ${secrets[4] ?? ''} <div> a < b`;
    const red = redact(raw, ['acme-demo.test']);
    const fragments = secrets.flatMap((s) =>
      Array.from({ length: s.length - 5 }, (_, i) => s.slice(i, i + 6)),
    );
    for (let max = 0; max <= red.length + 1; max++) {
      const out = (truncate(red, max) as string).replace('\n…[truncated]', '');
      expect(out.length).toBeLessThanOrEqual(max);
      for (const f of fragments) expect(out, `max ${String(max)}`).not.toContain(f);
      // Every "<" left either starts a whole marker or is not the start of one.
      for (const m of out.matchAll(/<[a-z-]*>?/g)) {
        const tag = m[0];
        const whole = MARKERS.includes(tag);
        const partial = !whole && MARKERS.some((k) => k.startsWith(tag));
        expect(partial && m.index + tag.length === out.length, `max ${String(max)}: ${out}`).toBe(
          false,
        );
      }
    }
  });
});
