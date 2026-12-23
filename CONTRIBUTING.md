# Contributing

The user approved the Phase 0 baseline. Experimental implementation for Phases 1–9 is in progress. Start scope changes in the [requirements intake](input/requirements.md). See the [specification status](specs/status.json) and [task index](docs/tasks/README.md) for scope and traceability.

## Change workflow

1. Record new requirements in `input/requirements.md`.
2. Update `docs/requirements/product-spec.md`, the architecture, the API contract, and the task index.
3. Record individual tasks in `docs/tasks/TASK-*.md`.
4. Write tests before implementing the change and keep the scope focused.
5. In the pull request, describe the changes, verification results, and open items.

Modify files in this project only. Leave dependency source code untouched. Keep keys, mnemonic phrases, tokens, and other sensitive credentials out of commits.

Use Node.js 24 or later and Python 3.11 or later. Run `npm ci --ignore-scripts`, `npm run check`, and `git diff --check`. Tests read fixed vectors. Run `npm run vectors:generate` only for an explicit specification change and review the generated output. Tests must never update their expected values automatically.

The vector generator uses publicly known test keys. Keep real funds away from these keys. The repository includes experimental Rust and TypeScript code and live regtest coverage. See the [development guide](docs/development.md) for instructions. The full runtime for handling funds and the audit are still pending. Report separate results for specification checks, vector checks, node tests, and security audits. Each verifies different aspects of the project.
