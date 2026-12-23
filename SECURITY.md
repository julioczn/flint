# Security policy

Flint stores API credentials and can let AI agents send requests, so security reports are taken seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through
[GitHub's private vulnerability reporting](https://github.com/julioczn/flint/security/advisories/new)
(Security tab → *Report a vulnerability*).

Include what you found, how to reproduce it and the version / OS you used.

## Supported versions

Only the latest version gets security fixes.

## Scope

Things we especially want to hear about:

- Ways for an AI agent (assistant or MCP client) to send a request that may change data, or to send a secret to a new
  server, **without** the user's approval.
- Ways to reach the MCP server from another machine or from a web page, or to use it without the token.
- Leaks of secrets: to an agent, to the synced GitHub repository, to logs, or to disk in plain text.
- Code execution from a response, an imported file or a synced repository.

Known limit, not a vulnerability: a credential typed straight into a request body or URL is not treated as a secret
(use `{{variables}}` there). Also out of scope: attacks that require an already compromised machine or user account, and
the not notarized status of the macOS build.
