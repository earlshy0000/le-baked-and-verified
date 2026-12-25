// Kept as strings (not files) so the built dist/ needs no copied assets. Synthetic data only.

export const CONFIG_TEMPLATE = `project:
  name: acme-shop
  repoPath: ../acme-shop            # app/test repo to analyze
  testDir: tests                     # Playwright tests root
  pageObjectDir: tests/pages
  # redactDomains: [acme-shop.example]   # replaced with <client-domain> before any LLM call

db: ./.bake-verify/acme-shop.sqlite

risk:
  impactWeights:                     # must sum to 1.0
    revenue: 0.30
    usersAffected: 0.25
    dataIntegrity: 0.20
    regulatory: 0.15
    reputation: 0.10
  likelihoodWeights:                 # must sum to 1.0
    churn: 0.35
    defectHistory: 0.30
    complexity: 0.20
    coverageGap: 0.15
  churnWindowDays: 90
  tierThresholds: { p0: 16, p1: 10, p2: 5 }   # score >= threshold
  floorP1IfImpact: 5                 # revenue/dataIntegrity/regulatory == 5 → at least P1

features:
  file: ./features.yaml

flaky:
  windowDays: 30
  minRuns: 5
  investigateRate: 0.02
  quarantineRate: 0.10

select:
  alwaysInclude: [P0]
  mappings:                          # source globs → feature ids in features.yaml
    - glob: "src/checkout/**"
      features: [checkout]
    - glob: "src/account/**"
      features: [profile-edit]
  fallbackOnUnknown: P1              # unmapped change → run P0 + P1
  # testMatch: ["**/*.e2e.ts"]       # spec files, relative to testDir (default: Playwright's)

llm:
  enabled: true
  provider: ollama
  host: http://127.0.0.1:11434
  model: qwen3.5:9b-q8_0
  temperature: 0
  numCtx: 8192
  timeoutMs: 60000
  keepAlive: 10m
  maxConcurrency: 1
  cache: true
`;

export const FEATURES_TEMPLATE = `features:
  - id: checkout
    name: Checkout & payment
    description: Card and wallet payment for orders; creates the order record.   # optional, for assess --ai --suggest
    # A path is a route, or { path, tests } to map tests to that route.
    paths:
      - /cart
      - path: /checkout
        tests: ["tests/checkout/payment.spec.ts"]
    impact: { revenue: 5, usersAffected: 5, dataIntegrity: 4, regulatory: 3, reputation: 5 }
    complexity: 4          # 1-5, consultant judgment or from code metrics
    defectsLast90d: 3      # from the client's issue tracker
    tests: ["tests/checkout/**/*.spec.ts"]   # optional
    tags: ["@checkout"]
  - id: profile-edit
    name: Edit profile
    paths: [/account/profile]
    impact: { revenue: 1, usersAffected: 2, dataIntegrity: 3, regulatory: 2, reputation: 2 }
    complexity: 2
    defectsLast90d: 0
    tests: ["tests/account/profile.spec.ts"]
    tags: ["@profile"]
`;

// What init writes (Earl, 2026-12-25): files that work as they are. No features and no
// mappings, so ingest, flaky and dashboard run at once; the examples above stay as comments.
const MAPPINGS_EXAMPLE = `  mappings:                          # source globs → feature ids in features.yaml
    - glob: "src/checkout/**"
      features: [checkout]
    - glob: "src/account/**"
      features: [profile-edit]
`;

export const CONFIG_STARTER = CONFIG_TEMPLATE.replace(
  MAPPINGS_EXAMPLE,
  `  mappings: []                       # source globs → feature ids in features.yaml, for example:
${MAPPINGS_EXAMPLE.split('\n')
  .slice(1)
  .filter((l) => l !== '')
  .map((l) => `  #${l.slice(1)}`)
  .join('\n')}
`,
);

export const FEATURES_STARTER = `# Add features here for risk tiers (assess), test selection (select) and the audit report.
# ingest, flaky and dashboard work without any. Example:
#
${FEATURES_TEMPLATE.split('\n')
  .slice(1)
  .filter((l) => l !== '')
  .map((l) => `# ${l}`)
  .join('\n')}
features: []
`;
