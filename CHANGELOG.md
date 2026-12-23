# Changelog

All notable changes to Flint are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-23

### Added
- **OAuth 2**: client credentials, sign-in with the browser (with PKCE) and password. Tokens are kept encrypted and
  renewed by themselves. Imported from Postman, Insomnia, Bruno and OpenAPI.
- **Tests without code** on the status, time, headers, body or a JSON value, and **running a collection or folder** in
  order. Agents can write tests and run collections too, with your approval for what may change data.
- **Command line** (`flint-cli.mjs`): runs a synced repository or exported folder in CI, with JUnit output.
- **Cookies**, kept between requests and shown in the new Network window.
- **Proxy** (the system's by default) and **certificates**: a private authority, and client certificates by server.
- **Export** a collection to Postman or as a folder of YAML files, and an environment to Postman, without the secrets.
  Folders of Flint's own can be imported.
- Copy a request as JavaScript, Python or Go, besides cURL.
- Filter a JSON response by path.

### Changed
- Requests now go through the system's proxy when there is one. It can be turned off in Network.

## [0.2.0] - 2026-12-23

### Added
- **Import from other apps already on the computer**: Insomnia, Bruno, Yaak and Thunder Client are found by themselves;
  you choose the collections. Postman's come from the account, with an API key that isn't saved.
- **Socket.IO** (servers 3 and 4): events with several arguments and acks, namespaces, handshake auth, automatic
  reconnection. Agents can use it too, and Insomnia's Socket.IO requests are imported.
- The response can go **below** the request instead of beside it (button in the top bar, or Ctrl/⌘ L).
- Import of files and folders from Insomnia, Bruno (`.bru` and OpenCollection), Yaak, Hoppscotch, Thunder Client,
  OpenAPI/Swagger, HAR and `.http`, besides Postman.
- Requests have a **description**, which is imported too. Imported scripts that only save values of the response become
  captures.
- Imported variables named like a credential come in as secrets, and what couldn't be brought is listed.

## [0.1.0] - 2026-12-23

First version. The interface is in Brazilian Portuguese only, for now.

### Added
- **HTTP, GraphQL, JSON-RPC, gRPC and WebSocket** in one window, one request at a time, with its parts in tabs.
- JSON and XML bodies complete quotes, colons, brackets and closing tags while you type.
- **Environments** with `{{variables}}`, secrets encrypted on your computer, and values captured from responses.
- **Import** from cURL and from Postman collections and environments.
- **GitHub sync**: collections and environments in a private repository of yours, without the secrets.
- **AI assistant** and **MCP server**: anything that may change data waits for your approval.
- Packages for macOS, Windows and Linux.
