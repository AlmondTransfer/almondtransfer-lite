# Contributing

- **Code contributions are not taken for now** ([DECISIONS D51](docs/DECISIONS.md)). Issues are welcome:
  bugs, questions, ideas.
- **Security issues** go through [SECURITY.md](SECURITY.md), never a public issue.
- **The gate.** `pnpm gate` must pass. Never skip, disable or loosen a check to make it pass.
- **Commits** are small, one logical change each: `type(area): summary`, where type is one of feat, fix,
  docs, test, refactor, chore or ci.
- **Cryptography.** No new construction, format change or crypto dependency without an issue first
  ([docs/CRYPTO.md](docs/CRYPTO.md)).
- **Prior art.** SkySend (AGPL) solves a similar problem. Do not copy or translate its code into this
  repository.
