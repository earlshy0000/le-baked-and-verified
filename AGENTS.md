# AGENTS.md — working rules for this repo

Read `docs/02-architecture.md`, `docs/03-business-logic.md` and `docs/04-ollama-integration.md` before writing code. They are the spec.

## Rules
- TypeScript strict, Node 24.15+ (dev and CI on 24 LTS, see .nvmrc), pnpm, vitest.
- `src/core/**` is pure: no fs, no network, no git, no LLM imports. Everything else goes through `src/adapters` or `src/llm`.
- Every rule in 03-business-logic.md needs a unit test; use its worked examples as fixtures.
- The LLM never changes computed numbers. Every AI task has a deterministic fallback, and every command must work with Ollama stopped (`--no-ai`).
- Validate all external input (config, YAML, reports, LLM output) with zod.
- Never put real client data in fixtures, tests or commits. `clients/` and `business/` are gitignored.
- CI must not need Ollama: tests use `FakeProvider` or mocked fetch.

## Commands
- `pnpm test`: unit tests
- `pnpm lint && pnpm typecheck`
- `pnpm dev <command>` or `pnpm dev -- <command>`: run the CLI via tsx (both work)
- `pnpm demo`: build the demo project and a month of synthetic results into `.bake-verify/demo-project`; it prints the `assess`, `ingest` and `flaky` commands to try
- `PDF_IT=1 pnpm test:it`: renders a PDF with Playwright's Chromium or the installed Google Chrome (optional)
- `OLLAMA_IT=1 pnpm test:it`: integration tests against local Ollama (optional; model `qwen3.5:9b-q8_0`, or set `OLLAMA_MODEL`; add `--silent=false` to see the timings)

## Current milestone
See `docs/05-roadmap.md`. Work one checklist item per branch/PR.
