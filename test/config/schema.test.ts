import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import {
  checkMappings,
  ConfigSchema,
  FeaturesSchema,
  parseConfig,
  parseFeatures,
  type Config,
  type Feature,
  type FeatureInventory,
} from '../../src/config/schema.js';
import { CONFIG_TEMPLATE, FEATURES_TEMPLATE } from '../../src/config/templates.js';
import { BakeVerifyError } from '../../src/errors.js';

// Fresh, mutable copies of the templates (synthetic data from 02 §4–5).
const config = (): Config => ConfigSchema.parse(parse(CONFIG_TEMPLATE));
const features = (): FeatureInventory => FeaturesSchema.parse(parse(FEATURES_TEMPLATE));
const okConfig = (c: Config): boolean => ConfigSchema.safeParse(c).success;
const okFeatures = (f: FeatureInventory): boolean => FeaturesSchema.safeParse(f).success;
/** Marks a deliberately invalid fixture value. */
const bad = (value: unknown): never => value as never;
function feat(f: FeatureInventory, i = 0): Feature {
  const feature = f.features[i];
  if (!feature) throw new Error(`fixture has no feature ${String(i)}`);
  return feature;
}

function errorOf(fn: () => unknown): BakeVerifyError {
  try {
    fn();
  } catch (err) {
    if (err instanceof BakeVerifyError) return err;
    throw err;
  }
  throw new Error('expected a BakeVerifyError');
}

describe('templates', () => {
  it('both templates are valid and their mappings resolve', () => {
    const c = parseConfig(CONFIG_TEMPLATE, 'config');
    const f = parseFeatures(FEATURES_TEMPLATE, 'features');
    expect(() => {
      checkMappings(c, f);
    }).not.toThrow();
  });
});

describe('config: weights sum to 1.0 (±0.001) (03 §1.6)', () => {
  it('accepts 1.0005', () => {
    const c = config();
    c.risk.impactWeights.revenue = 0.3005;
    expect(okConfig(c)).toBe(true);
  });

  it.each([
    ['impactWeights', (c: Config) => (c.risk.impactWeights.revenue = 0.302)], // sum 1.002
    ['likelihoodWeights', (c: Config) => (c.risk.likelihoodWeights.churn = 0.348)], // sum 0.998
  ])('rejects %s off by 0.002', (group, mutate) => {
    const c = config();
    mutate(c);
    const err = errorOf(() => parseConfig(stringify(c), 'bake-verify.config.yaml'));
    expect(err.message).toContain('weights must sum to 1.0');
    expect(err.message).toContain(`risk.${group}`);
  });
});

describe('config: tierThresholds must be p0 > p1 > p2', () => {
  it('accepts strictly descending thresholds', () => {
    const c = config();
    c.risk.tierThresholds = { p0: 16, p1: 10, p2: 5 };
    expect(okConfig(c)).toBe(true);
  });

  it.each([
    [{ p0: 10, p1: 10, p2: 5 }],
    [{ p0: 16, p1: 5, p2: 5 }],
    [{ p0: 10, p1: 16, p2: 5 }],
    [{ p0: 16, p1: 10, p2: 12 }],
  ])('rejects %j', (thresholds) => {
    const c = config();
    c.risk.tierThresholds = thresholds;
    const err = errorOf(() => parseConfig(stringify(c), 'cfg'));
    expect(err.message).toContain('tierThresholds must be p0 > p1 > p2');
    expect(err.message).toContain('risk.tierThresholds');
  });
});

describe('config: other fields', () => {
  it('rejects unknown keys (typos)', () => {
    const c = config();
    Object.assign(c.risk, { churnWindowDay: 90 });
    expect(okConfig(c)).toBe(false);
  });

  it('rejects a non-URL llm.host', () => {
    const c = config();
    c.llm.host = 'localhost';
    expect(okConfig(c)).toBe(false);
  });

  it.each([
    'http://127.0.0.1:11434',
    'http://localhost:11434',
    'http://[::1]:11434',
    'http://LOCALHOST:11434/',
  ])('accepts llm.host %s on this machine', (host) => {
    const c = config();
    c.llm.host = host;
    expect(okConfig(c)).toBe(true);
  });

  it.each([
    'http://0.0.0.0:11434',
    'http://192.168.1.20:11434',
    'https://ollama.example.com',
    'http://localhost.example.com:11434',
    'http://127.0.0.1.nip.io:11434',
    'http://localhost@example.com:11434',
    'ftp://127.0.0.1:11434',
  ])('refuses llm.host %s: Ollama only on localhost', (host) => {
    const c = config();
    c.llm.host = host;
    expect(errorOf(() => parseConfig(stringify(c), 'cfg')).message).toContain(
      'llm.host must be on this machine (127.0.0.1, localhost or [::1]): Ollama has no authentication',
    );
  });

  it('defaults numCtx to 8192 and loadTimeoutMs to 180000', () => {
    const c = parse(CONFIG_TEMPLATE) as { llm: Record<string, unknown> };
    delete c.llm.numCtx;
    const parsed = ConfigSchema.parse(c);
    expect([parsed.llm.numCtx, parsed.llm.loadTimeoutMs]).toEqual([8192, 180_000]);
  });

  it('has no fallback model in the template, and accepts one if set', () => {
    const c = config();
    expect(c.llm.fallbackModel).toBeUndefined();
    c.llm.fallbackModel = 'some-small-model';
    expect(okConfig(c)).toBe(true);
  });

  it('accepts llm.redact: true from older configs, refuses false', () => {
    const c = config();
    expect(c.llm).not.toHaveProperty('redact');
    expect(okConfig({ ...c, llm: { ...c.llm, redact: true } })).toBe(true);
    expect(
      errorOf(() => parseConfig(stringify({ ...c, llm: { ...c.llm, redact: false } }), 'cfg'))
        .message,
    ).toContain('redaction cannot be turned off');
  });

  it('names the failing field path', () => {
    const c = config();
    c.risk.churnWindowDays = 0;
    expect(errorOf(() => parseConfig(stringify(c), 'cfg')).message).toContain(
      'risk.churnWindowDays',
    );
  });

  it('reports YAML syntax errors with a line number', () => {
    const err = errorOf(() => parseConfig('project:\n  name: [unclosed\n', 'cfg'));
    expect(err.message).toMatch(/Invalid YAML in cfg: .*line \d+/s);
  });
});

describe('config: project.redactDomains (optional)', () => {
  it('may be absent', () => {
    const c = config();
    delete c.project.redactDomains;
    expect(okConfig(c)).toBe(true);
  });

  it('accepts a list of domains', () => {
    const c = config();
    c.project.redactDomains = ['acme-shop.example', 'acme.test'];
    expect(ConfigSchema.parse(c).project.redactDomains).toEqual(['acme-shop.example', 'acme.test']);
  });

  it.each([[[42]], [['']], ['acme.example']])('rejects %j', (value) => {
    const c = config();
    c.project.redactDomains = bad(value);
    expect(okConfig(c)).toBe(false);
  });
});

describe('features: ratings are integers 1–5 (03 §1.6)', () => {
  it.each([0, 6, 2.5])('rejects impact rating %s', (value) => {
    const f = features();
    feat(f).impact.revenue = value;
    expect(okFeatures(f)).toBe(false);
  });

  it.each([0, 6, 3.5])('rejects complexity %s', (value) => {
    const f = features();
    feat(f).complexity = value;
    expect(okFeatures(f)).toBe(false);
  });

  it('rejects negative or fractional defectsLast90d', () => {
    for (const value of [-1, 1.5]) {
      const f = features();
      feat(f).defectsLast90d = value;
      expect(okFeatures(f)).toBe(false);
    }
  });
});

describe('features: tags are optional', () => {
  it('defaults missing tags to []', () => {
    const f = features();
    Reflect.deleteProperty(feat(f), 'tags');
    expect(feat(FeaturesSchema.parse(f)).tags).toEqual([]);
  });

  it('keeps given tags', () => {
    expect(feat(features()).tags).toEqual(['@checkout']);
  });

  it('rejects an empty tag', () => {
    const f = features();
    feat(f).tags = [''];
    expect(okFeatures(f)).toBe(false);
  });
});

describe('features: ids', () => {
  it('rejects a duplicate id and names it', () => {
    const f = features();
    feat(f, 1).id = 'checkout';
    expect(errorOf(() => parseFeatures(stringify(f), 'features.yaml')).message).toContain(
      'duplicate feature id "checkout"',
    );
  });
});

describe('features: tests and per-path tests are optional', () => {
  it('accepts a feature without feature-level tests', () => {
    const f = features();
    delete feat(f).tests;
    expect(okFeatures(f)).toBe(true);
  });

  it('accepts a plain string path', () => {
    const f = features();
    feat(f).paths = ['/cart'];
    expect(feat(FeaturesSchema.parse(f)).paths).toEqual(['/cart']);
  });

  it('accepts { path, tests }', () => {
    const f = features();
    feat(f).paths = [{ path: '/checkout', tests: ['tests/checkout/a.spec.ts'] }];
    expect(feat(FeaturesSchema.parse(f)).paths).toEqual([
      { path: '/checkout', tests: ['tests/checkout/a.spec.ts'] },
    ]);
  });

  it('accepts { path } without tests', () => {
    const f = features();
    feat(f).paths = [{ path: '/checkout' }];
    expect(okFeatures(f)).toBe(true);
  });

  it('accepts both forms mixed in one feature', () => {
    const f = features();
    feat(f).paths = ['/cart', { path: '/checkout', tests: ['t.spec.ts'] }];
    expect(okFeatures(f)).toBe(true);
  });

  it.each([
    [{ tests: ['t.spec.ts'] }], // missing path
    [{ path: '' }],
    [{ path: '/checkout', tests: 't.spec.ts' }], // tests not a list
    [{ path: '/checkout', test: ['t.spec.ts'] }], // typo'd key
    [42],
  ])('rejects path entry %j', (entry) => {
    const f = features();
    feat(f).paths = [bad(entry)];
    expect(okFeatures(f)).toBe(false);
  });
});

describe('checkMappings: unknown feature ids are a config error (03 §1.6)', () => {
  it('names every unknown id once', () => {
    const c = config();
    c.select.mappings.push(
      { glob: 'src/auth/**', features: ['login', 'signup'] },
      { glob: 'src/sso/**', features: ['login'] },
    );
    const err = errorOf(() => {
      checkMappings(c, features());
    });
    expect(err.message).toBe('Unknown feature ids in select.mappings: login, signup');
    expect(err.hint).toContain('./features.yaml');
  });
});

describe('select.testMatch (decisions.md "Import graph")', () => {
  it('is optional and takes non-empty globs', () => {
    const c = config();
    expect(c.select.testMatch).toBeUndefined();
    c.select.testMatch = ['**/*.e2e.ts'];
    expect(okConfig(c)).toBe(true);
    c.select.testMatch = [];
    expect(okConfig(c)).toBe(false);
    c.select.testMatch = bad(['']);
    expect(okConfig(c)).toBe(false);
  });
});

describe('features: description is optional, at most 500 characters (decisions A7)', () => {
  it('may be absent, and the template has one', () => {
    const f = features();
    expect(feat(f).description).toMatch(/^Card and wallet payment/);
    delete feat(f).description;
    expect(okFeatures(f)).toBe(true);
  });

  it('accepts 500 characters and rejects 501 or empty', () => {
    const f = features();
    feat(f).description = 'x'.repeat(500);
    expect(okFeatures(f)).toBe(true);
    feat(f).description = 'x'.repeat(501);
    expect(okFeatures(f)).toBe(false);
    feat(f).description = '';
    expect(okFeatures(f)).toBe(false);
  });
});
