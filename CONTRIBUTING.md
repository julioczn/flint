# Contributing to Flint

Thanks for your interest! Bug reports, ideas and pull requests are all welcome.

- **Bugs and ideas**: open an [issue](https://github.com/julioczn/flint/issues) first, especially for larger changes.
- **Security problems**: don't open a public issue; see [SECURITY.md](SECURITY.md).
- Issues can be in English, Portuguese or Spanish.

## Development setup

Requires **Node.js 22.18+** and macOS, Windows or Linux.

```bash
git clone https://github.com/julioczn/flint.git
cd flint
npm install
FLINT_PROFILE_DIR=/tmp/flint-dev npm run dev
```

`FLINT_PROFILE_DIR` keeps your real collections out of it. `FLINT_GITHUB_API` points the sync at another GitHub API, and `FLINT_POSTMAN_API` the import at another Postman API.
If Electron's binary is missing after the install, run `node node_modules/electron/install.js`.

## How the code is organized

- `shared/`: model, variables, secrets and importers, used by both sides.
- `electron/net/`: one file per protocol, and `run.cts`, which turns a saved request into a call.
- `electron/net/network.cts`, `oauth.cts` and `suite.cts`: proxy, certificates and cookies; tokens; running a collection.
- `electron/cli.cts`: the command line, bundled into one file by `npm run build:cli`.
- `electron/ai/`: agent tools, approvals and secret masking (`hub.cts`), the MCP server and the assistant.
- `electron/github-sync.cts` and `electron/lib/files.cts`: sync, YAML files and three-way merge.
- `src/`: the Vue 3 interface. It is sandboxed: no Node.js, only `window.flint` from `electron/preload.cts`.

## Guidelines

- One request on screen, with its parts in tabs. No tabs of open requests: that is the point of the app.
- User-facing text goes through `t()`, with the Portuguese text as the key.
- Agents must never get a secret's value, nor change data without the user's approval. The tests check it: extend them.
- Strict TypeScript, erasable syntax only (no enums, namespaces or parameter properties).
- Before a PR: `npm run typecheck`, `npm run build`, `npm test`, and try the app (`npm start`).

## Releasing

1. Set the version in `package.json` (`npm version --no-git-tag-version <version>`) and give it a section in `CHANGELOG.md`.
2. On `main`, push the tag `v<version>`. The Release workflow builds every package, starts each one
   (`scripts/smoke.mts`) and attaches them to a **draft** release.
3. Read the draft and publish it.

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
