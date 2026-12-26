# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Before you start

- For a bug, open an issue with the bug template.
- For a bigger change, open an issue first so we can agree on the approach.
- Read [AGENTS.md](AGENTS.md): it lists the rules the code follows.

## Set up

You need Node 24.15+ (see `.nvmrc`) and pnpm.

```bash
pnpm install
pnpm test
pnpm demo   # builds a demo project and prints commands to try
```

Ollama is optional. Every command works with `--no-ai`, and the tests never need it.

## Pull requests

- One change per pull request.
- Add or update a test that fails without your change.
- Run `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check` before you push.
- `src/core/**` stays pure: no file system, network, git or LLM calls.
- The LLM never changes a computed number.
- Never commit real client data, test results or credentials. Use synthetic fixtures.

By contributing you agree that your work is released under the [MIT License](LICENSE)
and that you follow the [Code of Conduct](CODE_OF_CONDUCT.md).
