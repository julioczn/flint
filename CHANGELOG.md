# Changelog

All notable changes to Flint are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
