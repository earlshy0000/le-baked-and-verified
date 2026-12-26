# Security policy

## Supported versions

Only the latest release on npm (`bake-verify`) gets security fixes.

## Reporting a vulnerability

Please do not open a public issue. Report it privately through
[GitHub private vulnerability reporting](https://github.com/earlshy0000/le-baked-and-verified/security/advisories/new).

Include the version (`bake-verify --version`), what you ran, and what happened.
You should get a reply within 7 days.

## Scope

bake-verify runs on your machine. It reads your repo, your test reports and its
own SQLite file, and it only talks to Ollama on localhost. Reports of anything
that sends data off the machine, reads outside the configured repo, or runs code
from a test report are especially welcome.
