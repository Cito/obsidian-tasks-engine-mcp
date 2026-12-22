<div align="center">

# Obsidian Tasks Engine MCP

**Let your AI assistant query your Obsidian tasks
with the plugin's own engine.**

[![CI](https://github.com/Cito/obsidian-tasks-engine-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/Cito/obsidian-tasks-engine-mcp/actions/workflows/ci.yml)
[![Obsidian Tasks 8.7.0](https://img.shields.io/badge/Obsidian%20Tasks-8.7.0-7C3AED?logo=obsidian&logoColor=white)](https://github.com/obsidian-tasks-group/obsidian-tasks)
[![MCP](https://img.shields.io/badge/MCP-stdio%20%7C%20HTTP-111111?logo=modelcontextprotocol&logoColor=white)](https://modelcontextprotocol.io)
[![Node.js ≥ 22.12](https://img.shields.io/badge/Node.js-%E2%89%A5%2022.12-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![License: MIT](https://img.shields.io/github/license/Cito/obsidian-tasks-engine-mcp)](LICENSE)

<img src="https://raw.githubusercontent.com/Cito/obsidian-tasks-engine-mcp/main/docs/images/demo.gif" width="720" alt="Screen recording: the user types “whats on this week? skip blocked”; the assistant calls query_tasks and answers with a table of six tasks, Monday to Saturday.">

*OpenCode with Mistral Large 4, using this server and its skill on a demo vault.*

</div>

Ask what is due this week, what is blocked or what you finished last month, and
your assistant answers from the tasks in your [Obsidian](https://obsidian.md)
vault.

This [MCP](https://modelcontextprotocol.io) server gives the assistant the
[query language] of the
[Obsidian Tasks](https://publish.obsidian.md/tasks/) plugin. It runs the
plugin's own query engine and not a reimplementation, so a query finds the same
tasks here as in a `tasks` block in Obsidian.

- **The whole query language works**, including boolean combinations, relative
  dates, recurrence and dependencies. Only instructions that run JavaScript, such
  as `filter by function`, are switched off.
- **No filter is dropped silently.** The assistant gets an error for a line the
  engine does not understand, never a quietly reduced result.
- **It never writes to your vault**, and it reads nothing outside it.
- **Obsidian does not have to be running**, or even be installed.

## Setup

**1.** Install [Node.js](https://nodejs.org) 22.12 or newer. You don't need to
clone or build anything.

**2.** Add the server to your assistant app. Replace `/path/to/vault` with the
full path of your vault, the folder that contains `.obsidian`.

*Claude Code:*

```bash
claude mcp add --scope user obsidian-tasks -- npx -y obsidian-tasks-engine-mcp@0.2.1 -root /path/to/vault
```

*Codex CLI:*

```bash
codex mcp add obsidian-tasks -- npx -y obsidian-tasks-engine-mcp@0.2.1 -root /path/to/vault
```

*Claude Desktop* (Settings → Developer → Edit Config), and most other apps with
a JSON configuration:

```json
{
  "mcpServers": {
    "obsidian-tasks": {
      "command": "npx",
      "args": ["-y", "obsidian-tasks-engine-mcp@0.2.1", "-root", "/path/to/vault"]
    }
  }
}
```

**3.** Quit the app completely, start it again, and ask: "What's on this week?"

If something does not work, or for VS Code with GitHub Copilot, Windows and
other details, see **[docs/SETUP.md](docs/SETUP.md)**.

### Updates

The command names a version, so you decide when to update: change the number and
restart the app. [More about updates](docs/SETUP.md#updates-and-working-offline).

### A skill for the assistant

The skill teaches the assistant when to query and how to read the answer. Some
apps, Claude Code among them, get it from the server automatically. For the
others, [install it](docs/SETUP.md#a-skill-for-the-assistant).

## An example

> **You:** What do I have to get done this week? Leave out anything I can't
> start yet or that's still waiting on something else.

The assistant turns that into a Tasks query:

```
not done
(due before in 7 days) OR (scheduled before in 7 days)
starts before tomorrow
is not blocked
group by filename
sort by priority
```

The server runs it over the vault and returns the matching tasks, together with
an explanation of how the engine understood each line. The engine picks the
tasks, not the language model. [See the full
response](docs/USAGE.md#what-a-response-looks-like).

## Your vault stays private

- The server reads only the folders you name with `-root`. `-scope` narrows that
  to a part of the vault.
- It returns only tasks, plus the items nested under them if the query says
  `show tree`. Those nested items come along
  [even if they do not match the query](docs/USAGE.md#show-tree).
- The server makes no network calls. Its answers go to your assistant, though, and
  if that uses a cloud model, to the model's provider.
- The optional HTTP mode listens on this machine only.

The full risk model is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#security-matters-as-much-as-correctness).
Please report security problems privately, as described in
[SECURITY.md](SECURITY.md).

## More

| | |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | every app, Windows, updates, the skill, building from source |
| [docs/USAGE.md](docs/USAGE.md) | the three tools, HTTP, limiting what can be read, the command-line tool, checking your own vault |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | how it works and why, security, and what the server will never do |
| [docs/TODO.md](docs/TODO.md) | open items |
| [CONTRIBUTING.md](CONTRIBUTING.md) | how to work on the code |

Built and tested against **obsidian-tasks 8.7.0**.

## Acknowledgements

This server is a thin layer on top of other people's work.

- **[Obsidian](https://obsidian.md)**, made by a small independent team founded
  by Erica Xu and Shida Li, keeps notes as plain Markdown files in a folder.
  That is why other programs can read a vault, too.
- **[Obsidian Tasks](https://github.com/obsidian-tasks-group/obsidian-tasks)**,
  created by Martin Schenck and developed and maintained by Clare Macrae and
  Ilyas Landikov, together with many contributors. This server runs their query
  engine and relies on much more of their work: the parser, the documentation
  that `tasks_query_syntax` is generated from, and the real Obsidian data used
  in the comparison tests. This project is only possible because they kept the
  query code so cleanly separated from Obsidian.

If the Tasks plugin is useful to you, consider
[sponsoring its development](https://github.com/sponsors/claremacrae).

Code, tests and documentation were written with
[Claude Code](https://claude.com/claude-code), under human direction and review.

## License

MIT, © Christoph Zwerschke, see [LICENSE](LICENSE).

[obsidian-tasks](https://github.com/obsidian-tasks-group/obsidian-tasks) is MIT
as well (© 2021 Clare Macrae, Ilyas Landikov and Martin Schenck). It is included
as a git submodule, unmodified. A build bundles it with the other dependencies
and lists their licences in `THIRD_PARTY_NOTICES.md`. If you pass a build on,
pass that file on too.

This is a third-party project. It is not affiliated with Obsidian or with the
Obsidian Tasks project, and neither endorses it. If something goes wrong here,
please report it in this issue tracker and not upstream.

[query language]: https://publish.obsidian.md/tasks/Queries/About+Queries
