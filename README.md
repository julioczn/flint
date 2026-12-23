<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="Flint logo">
</p>

<h1 align="center">Flint</h1>

<p align="center">
  A free, open-source API client for HTTP, GraphQL, JSON-RPC, gRPC, WebSocket and Socket.IO.<br>
  One request at a time, with an AI assistant and an MCP server. Sibling of <a href="https://github.com/julioczn/graphite">Graphite</a>.
</p>

<p align="center">
  <a href="https://github.com/julioczn/flint/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/julioczn/flint/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-555"></a>
</p>

<p align="center">
  <a href="https://github.com/julioczn/flint/releases/latest">Download</a> ·
  <a href="README.pt-BR.md">Português</a>
</p>

![Flint](docs/assets/screenshots/http.png)

> The interface is in Brazilian Portuguese only, for now.

## Install

Download the latest build from **[Releases](https://github.com/julioczn/flint/releases/latest)**. Flint doesn't update
itself yet: to update, install the new version over the old one.

### macOS (Apple Silicon and Intel)

Open `Flint-<version>-arm64.dmg` (Apple Silicon) or `-x64.dmg` (Intel) and drag Flint to Applications.

The app is ad-hoc signed but **not notarized** (no paid Apple Developer ID), so Gatekeeper blocks the first launch.
Either go to **System Settings → Privacy & Security → Open Anyway**, or run:

```bash
xattr -dr com.apple.quarantine /Applications/Flint.app
```

### Windows (x64, Windows 10 or 11)

Run `Flint-Setup-<version>.exe` (installs for your user only, no admin rights), or unzip the portable
`Flint-<version>-win-x64.zip` and run `Flint.exe`. Neither is code-signed yet: if SmartScreen says "Windows protected
your PC", click **More info → Run anyway**.

### Linux (x64)

```bash
sudo apt install ./flint-apiclient_<version>_amd64.deb        # Debian, Ubuntu, Mint, Pop!_OS
sudo dnf install ./flint-apiclient-<version>.x86_64.rpm       # Fedora, RHEL, Rocky, AlmaLinux, CentOS Stream
sudo pacman -U ./flint-apiclient-<version>-x86_64.pacman      # Arch, Manjaro, EndeavourOS
```

The command is `flint`; the package is `flint-apiclient` because `flint` is a number theory library in those
distributions. Or use the portable `Flint-<version>.AppImage` (`chmod +x` and run). Secrets are encrypted with the
desktop's keyring (GNOME Keyring, KWallet); without one, they are only obfuscated on disk.

## Build from source

With Node.js 22.18+:

```sh
git clone https://github.com/julioczn/flint.git && cd flint
npm install
npm start         # builds and opens
npm run dev       # hot reload
npm test          # no external network needed
npm run dist:mac  # .dmg and .zip in release/
```

If Electron's binary is missing after the install, run `node node_modules/electron/install.js`.

## Features

- **One request on screen**, not a row of open ones. `⌘K` jumps to any request or environment,
  `⌘[` goes back, `⌘Enter` sends, and everything saves itself.
- **HTTP**: JSON, forms, files, XML; auth inherited from the collection; live event streams.
- **GraphQL** with autocomplete from the server's schema, **JSON-RPC**, and **WebSocket**.
- **gRPC** from server reflection or `.proto` files, all streaming modes, with an example message filled in.
- **Socket.IO** (servers 3 and 4): events with acks, namespaces, handshake auth and automatic reconnection.
- **Environments**: `{{variables}}` in any field, and values captured from a response (`data.token`).
- **Auth**: bearer, basic, API key and **OAuth 2** (client credentials, sign-in with the browser and PKCE, password),
  with tokens renewed by themselves.
- **Tests without code**: status, time, header, body or a JSON value. Run a whole collection or folder in order.
- **Cookies**, **proxy** (the system's or your own) and **certificates**: a private authority, or a client certificate
  per server.
- **Filter** a JSON response (`items[?(@.price > 10)].name`), and copy a request as cURL, JavaScript, Python or Go.
- **Import** what Insomnia, Bruno, Yaak and Thunder Client keep on your computer (found automatically), your Postman
  account, or files: Postman, Insomnia, Bruno, Yaak, Hoppscotch, Thunder Client, OpenAPI/Swagger, HAR and `.http`.
  Paste a cURL command in the URL field. Scripts and tests are not imported.
- **Export** a collection to Postman or as a folder of YAML files, without the secrets.

## GitHub sync

Collections, environments and `.proto` files live in a **private** repository of yours, as YAML, one file per request.
Sign in with the `gh` CLI or a token (Contents: Read and write). It syncs by itself and merges changes from both sides;
if the same field changed in both, you keep the two versions.

**Secrets are not uploaded**: variables marked as secret, and credentials typed in auth, headers, parameters or form
fields whose name looks like a credential. They stay encrypted on your computer. Text in a raw body or URL goes as it is,
so use `{{variables}}` there.

## Command line

`flint-cli.mjs`, attached to each release, runs a synced repository or an exported folder and checks the tests. It needs
only Node.js 22+.

```sh
node flint-cli.mjs run ./my-api --env production --junit results.xml
```

It exits with 1 if anything fails. Secrets aren't in the files: pass each as `--var name=value` or in a
`FLINT_VAR_<NAME>` environment variable. WebSocket and Socket.IO requests are skipped, and OAuth sign-in with the browser
isn't available there. See `--help` for the other options.

## AI agents

![An agent asks for approval](docs/assets/screenshots/approval.png)

- **Assistant** (`⌘J`): your own Anthropic key, or any OpenAI-compatible provider, local ones included.
- **MCP server** for Claude Code, Cursor, VS Code and Claude Desktop. Local connections only, with a token.

GET, HEAD, OPTIONS and GraphQL queries go straight out. Anything else needs your approval, and so does changing a saved
request or a variable, or taking a secret to a server you haven't used. Agents never see the value of a secret.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). For security problems, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
