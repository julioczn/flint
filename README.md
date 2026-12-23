<p align="center">
  <img src="docs/assets/icon.svg" width="88" height="88" alt="Flint logo">
</p>

<h1 align="center">Flint</h1>

<p align="center">
  A free, open-source API client for HTTP, GraphQL, JSON-RPC, gRPC and WebSocket.<br>
  One request at a time, no tabs, with an AI assistant and an MCP server. Sibling of <a href="https://github.com/julioczn/graphite">Graphite</a>.
</p>

<p align="center">
  <a href="https://github.com/julioczn/flint/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/julioczn/flint/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-555"></a>
</p>

<p align="center"><a href="README.pt-BR.md">Português</a></p>

![Flint](docs/assets/screenshots/http.png)

> The interface is in Brazilian Portuguese only, for now.

## Run it

There are no downloads yet: build it from source with Node.js 22.18+.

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

- **No tabs**: one request on screen, its parts stacked in collapsible sections. `⌘K` jumps to any request or environment,
  `⌘[` goes back, `⌘Enter` sends, and everything saves itself.
- **HTTP**: JSON, forms, files, XML; auth inherited from the collection; live event streams.
- **GraphQL** with autocomplete from the server's schema, **JSON-RPC**, and **WebSocket**.
- **gRPC** from server reflection or `.proto` files, all streaming modes, with an example message filled in.
- **Environments**: `{{variables}}` in any field, and values captured from a response (`data.token`).
- **Import** by pasting a cURL command in the URL field, or from Postman files.

## GitHub sync

Collections, environments and `.proto` files live in a **private** repository of yours, as YAML, one file per request.
Sign in with the `gh` CLI or a token (Contents: Read and write). It syncs by itself and merges changes from both sides;
if the same field changed in both, you keep the two versions.

**Secrets are not uploaded**: variables marked as secret, and credentials typed in auth, headers, parameters or form
fields whose name looks like a credential. They stay encrypted on your computer. Text in a raw body or URL goes as it is,
so use `{{variables}}` there.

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
