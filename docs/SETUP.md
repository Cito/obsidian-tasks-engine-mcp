# Setup

The [README](../README.md#setup) has the short version. This page covers every
app, Windows, updates, Node version managers, building from source and the
skill.

- [The command](#the-command)
- Apps: [Claude Desktop](#claude-desktop), [Claude Code](#claude-code),
  [VS Code with GitHub Copilot](#vs-code-with-github-copilot),
  [Codex CLI](#codex-cli)
- If something does not work: [On Windows](#on-windows),
  [Node through fnm, nvm or volta](#if-you-use-node-through-fnm-nvm-or-volta)
- [Updates and working offline](#updates-and-working-offline)
- [A skill for the assistant](#a-skill-for-the-assistant)
- [From source](#from-source)

## The command

You need **[Node.js](https://nodejs.org) 22.12 or newer** and nothing else.
Your assistant app downloads the server from npm the first time it starts it,
so there is nothing to clone or build.

Every app below runs the same command:

```bash
npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault
```

`/path/to/vault` is the top folder of your vault, the one that contains
`.obsidian`. Write the path out in full, because apps do not expand `~`. For
more vaults, repeat `-root`. To check that Node and the package work, run
`npx -y obsidian-tasks-engine-mcp@0.3.0 --version` in a terminal first.

> **Installed Node just now? Restart the app completely.** An app that was
> already running does not see the new Node and cannot start `npx`.

## Claude Desktop

Settings → Developer → **Edit Config** opens `claude_desktop_config.json`. Put
the `obsidian-tasks` entry into its `mcpServers`. If the file already has an
`mcpServers` block, add the entry there and do not create a second one:

```json
{
  "mcpServers": {
    "obsidian-tasks": {
      "command": "npx",
      "args": ["-y", "obsidian-tasks-engine-mcp@0.3.0", "-root", "/path/to/vault"]
    }
  }
}
```

Quit Claude Desktop completely and start it again. If the server does not
appear, its log is `mcp-server-obsidian-tasks.log` in `~/Library/Logs/Claude`
(macOS) or `%APPDATA%\Claude\logs` (Windows).

The same `mcpServers` block works in most other apps with a JSON configuration,
for example in Gemini CLI's `~/.gemini/settings.json`.

## Claude Code

```bash
claude mcp add --scope user obsidian-tasks -- npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault
```

Everything after `--` is the command; `--scope user` makes it available in
every project. (On Windows, if `npx` is not found:
`… -- cmd /c npx -y obsidian-tasks-engine-mcp@0.3.0 -root C:/path/to/vault`.)

## VS Code with GitHub Copilot

In `~/.copilot/mcp-config.json` (or via the command palette, **MCP: Add
Server** → Command (stdio), saved under Global → Copilot Global):

```json
{
  "mcpServers": {
    "obsidian-tasks": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "obsidian-tasks-engine-mcp@0.3.0", "-root", "/path/to/vault"],
      "tools": ["*"]
    }
  }
}
```

Copilot starts the server on its own. If it does not, go to **MCP: List
Servers** → `obsidian-tasks` → Start Server; Show Output tells you what went
wrong. Ask your questions in Copilot Chat in **Agent** mode.

## Codex CLI

```bash
codex mcp add obsidian-tasks -- npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.obsidian-tasks]
command = "npx"
args = ["-y", "obsidian-tasks-engine-mcp@0.3.0", "-root", "/path/to/vault"]
```

## On Windows

- In JSON and in Codex's TOML, **double every backslash**
  (`"C:\\Users\\you\\Vault"`) or use forward slashes (`"C:/Users/you/Vault"`).
  A single `\` is a syntax error, and the app will not start the server.
- **In PowerShell**, typing `npx` may fail with "running scripts is disabled
  on this system": PowerShell blocks npm's script wrappers by default. Type
  `npx.cmd` instead, or use the Command Prompt. Apps are not affected.
- If an app reports that it cannot find `npx` although a terminal can, and a
  restart did not help, write `"command": "cmd"` with
  `"args": ["/c", "npx", "-y", "obsidian-tasks-engine-mcp@0.3.0", "-root", …]`.

## If you use Node through fnm, nvm or volta

Version managers put `node` on the `PATH` of a terminal only, so an app started
from the desktop does not see it. Give the app a path that does not change:

- **fnm** keeps a stable folder for its default version (`fnm default`). It is
  `aliases/default` inside the folder that `fnm env` shows as `FNM_DIR`; on
  macOS and Linux add `bin`, which usually gives
  `~/.local/share/fnm/aliases/default/bin`. Do not use the path that
  `command -v npx` or `(Get-Command npx).Source` shows in a terminal. It lies
  under `fnm_multishells` and is gone once the terminal closes.
- **nvm:** `command -v npx` shows the folder of the version in use. The path
  stops working when you uninstall that version.

On macOS and Linux, use `npx` from that folder as the command and add the same
folder to the server's `PATH`, so that `npx` finds the `node` next to it. Write
the paths out in full:

```
"command": "/home/you/.local/share/fnm/aliases/default/bin/npx",
"env": { "PATH": "/home/you/.local/share/fnm/aliases/default/bin:/usr/bin:/bin" },
```

On Windows, `npx.cmd` from that folder as the command is enough.

## Updates and working offline

The command names a version so that new code only reaches your vault when you
decide it should. To update, read the
[release notes](https://github.com/Cito/obsidian-tasks-engine-mcp/releases),
change the number in the app's configuration and restart the app. Fixes,
including security fixes, only go into the latest release
([SECURITY.md](../SECURITY.md)), so don't stay behind for long.

If you leave the version out (`npx -y obsidian-tasks-engine-mcp`), every
restart runs whatever is newest on npm. That saves you the edit, but it also
runs releases against your vault that you have not looked at.

This repository's release workflow builds and publishes each version from a
signed tag. If you want to check, the page on npmjs.com shows the
[provenance](https://docs.npmjs.com/generating-provenance-statements): the
commit and the workflow run the version came from.

**`npx` needs a connection to npm at every start**, even with a version named,
because it asks the registry each time. Without a network it waits about a
minute before it falls back to its cached copy, and some apps give up sooner.
To work offline, install the server once with
`npm install -g obsidian-tasks-engine-mcp@0.3.0`, and use
`"command": "obsidian-tasks-engine-mcp"` with only the server's own arguments
(`"-root", "/path/to/vault"`).

## A skill for the assistant

The tool descriptions tell an assistant *how* to write a query. The skill in
[skills/obsidian-tasks/](../skills/obsidian-tasks/SKILL.md) adds *when* to
query and *what to do with the answer*:

- ask the server whenever the question is about tasks, instead of searching
  the vault's files, because that is more accurate and more private;
- turn everyday questions ("what is overdue?", "what did I get done last
  week?") into queries;
- keep results short with `limit`, count with `limit 0`, and read the
  response's warnings before answering.

**The server offers the skill itself** ("Skills over MCP"). If your assistant
app supports this part of MCP, it gets the matching version along with the
server and you have nothing to install. Claude Code supports it from version
2.1.331, in interactive sessions (not in `claude -p` or the Agent SDK), and VS
Code with GitHub Copilot from 1.147. The
[working group](https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md)
lists other apps. The app may ask whether to use the skill, and ask again when
a new version changes it. If yours is one of them, skip
the installation below, or the skill shows up twice and the installed copy
falls behind the server.

For all other apps, install it. Skills are an open format that many assistants
read. With the GitHub CLI, this installs it for your user account; name your
assistant after `--agent` (`claude-code`, `github-copilot`, `codex`, `cursor`,
`gemini-cli`, …):

```bash
gh skill install Cito/obsidian-tasks-engine-mcp skills/obsidian-tasks --agent claude-code --scope user
```

It takes the skill from the latest release;
`gh skill preview Cito/obsidian-tasks-engine-mcp skills/obsidian-tasks` shows
it first. Without the GitHub CLI,
[`npx skills`](https://github.com/vercel-labs/skills) does the same:
`npx skills add Cito/obsidian-tasks-engine-mcp --skill obsidian-tasks -g -a claude-code`.
From a clone, link the folder instead, so that a `git pull` keeps it current:

```bash
mkdir -p ~/.claude/skills
ln -s "$PWD/skills/obsidian-tasks" ~/.claude/skills/obsidian-tasks
```

The self-check runs every example query in the skill, so the tests fail if the
engine stops understanding one.

## From source

For working on the server, or to run the [command-line tool](USAGE.md#the-command-line-tool):

```bash
git clone --recurse-submodules https://github.com/Cito/obsidian-tasks-engine-mcp.git obsidian-tasks-engine-mcp
cd obsidian-tasks-engine-mcp
npm install
npm run build
```

If you have already cloned without it, fetch the submodule afterwards:

```bash
git submodule update --init --depth 1
```

> **You need `--recurse-submodules`, and GitHub's "Download ZIP" does not
> include submodules.** After a ZIP download or a plain `git clone`,
> `vendor/obsidian-tasks` is empty. That submodule is the engine, so the build
> stops and tells you. Use the clone command above.

> **On Windows, allow long paths first.** The engine's test data has file
> names longer than Windows' old 260-character limit, and without this
> setting the clone stops halfway with "unable to create file":
>
> ```powershell
> git config --global core.longpaths true
> ```

> **`dist/` is not in the repo** (see `.gitignore`). Run
> `npm install && npm run build` after a fresh clone and after every
> `git pull`. Otherwise `dist/server.js` is missing and the server fails to
> start without telling you why.

Start a build with `node dist/server.js` and the same options as the `npx`
command above. In an app's configuration, that means `"command": "node"` with
the full path to `dist/server.js` as the first argument.
