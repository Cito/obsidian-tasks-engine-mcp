# Usage

What the server offers and how to run it in ways other than the default. To set
it up in an app, see [SETUP.md](SETUP.md).

- [The tools](#the-tools)
- [What a response looks like](#what-a-response-looks-like)
- [Long results](#long-results)
- [`show tree`](#show-tree)
- [The vault's settings](#the-vaults-settings)
- [Limiting what can be read](#limiting-what-can-be-read)
- [stdio or HTTP](#stdio-or-http)
- [The command-line tool](#the-command-line-tool)

## The tools

The server offers three tools:

| Tool | Parameters | Purpose |
|---|---|---|
| `query_tasks` | `rootDirs?`, `filters`, `includeDetails?`, `limit?` | Run a query |
| `explain_query` | `rootDirs?`, `filters` | Only check and explain a query, without reading the vault |
| `tasks_query_syntax` | none | Look up every available instruction, generated from the submodule's documentation |

Every response contains the explanation of the query and the vault settings in
force. If the engine did not understand a line, you get an error, **never** a
silently reduced result.

The tool names and parameters are the same as in the older Obsidian Tasks MCP
server written in Go; only the optional `limit` is new. To switch over, you only change the server's `command`
and `args` in the MCP configuration.

## What a response looks like

> **You:** What do I have to get done this week? Leave out anything I can't
> start yet or that's still waiting on something else.

The assistant turns that into a Tasks query and calls `query_tasks`:

```
not done
(due before in 7 days) OR (scheduled before in 7 days)
starts before tomorrow
is not blocked
group by filename
sort by priority
```

The plugin's engine runs it over the vault and the server answers with the
result, fenced off as data, followed by how every line was understood
(abridged):

```markdown
## Matches: 6 of 11 tasks

<vault-content>
#### [[Conference talk]]
- [ ] Send abstract to the programme committee 🆔 abstract ⏫ 📅 2026-09-14 (Conference talk)
- [ ] Book train to Berlin 📅 2026-09-16 (Conference talk)

#### [[Garden shed]]
- [ ] Order timber 🆔 timber 🔼 📅 2026-09-15 (Garden shed)

#### [[Household]]
- [ ] Renew passport ⏫ 📅 2026-09-11 (Household)
- [ ] Water the plants 🔁 every 3 days 📅 2026-09-13 (Household)
- [ ] Call the dentist ⏳ 2026-09-12 (Household)
</vault-content>

## Query as it ran

  (due before in 7 days) OR (scheduled before in 7 days) =>
    OR (At least one of):
      due before in 7 days =>
        due date is before 2026-09-19 (Saturday 19th September 2026)
      scheduled before in 7 days =>
        scheduled date is before 2026-09-19 (Saturday 19th September 2026)

  starts before tomorrow =>
    start date is before 2026-09-13 (Sunday 13th September 2026) OR no start date

  is not blocked
```

The engine chose these six tasks, not the language model, and a `tasks` block
inside Obsidian would show the same ones. Of the five that are missing, one is
done, two depend (⛔) on the abstract and the timber, one does not start until
the 20th, and one has no date at all.

As in Obsidian, each task is followed by the note it is in, and by the heading
above it if that is not the same: `(Note > Heading)`. If several notes have the
same name, you see the path instead. `hide backlink` in the query leaves this
out.

A query sent to the server is not in a note. So placeholders and presets that
stand for the query's own note, such as `{{query.file.folder}}` or
`preset this_folder`, are an error here. Name the note or folder instead, for
example `path includes Projects/`.

### Dates that are not read as written

The engine looks for a date in a line and ignores words it does not know. So
`due by friday` matches only tasks due on Friday itself, and `due within 7 days`
only those due on that one day. Obsidian does the same without a word; the
server returns the same tasks, but adds a note that says how the line was read.
For a period, write two lines:

```
due on or after today
due before in 7 days
```

### Two tasks with the same text

The note name matters most when the task text alone is ambiguous. Say you are
planning two trips, and both notes contain the same task. In `India.md`, it has
to wait for the visa:

```markdown
- [ ] Apply for the visa 🆔 visa
- [ ] Book the flights ⛔ visa
```

In `Portugal.md`, nothing is in the way:

```markdown
- [ ] Book the flights
```

> **You:** Which flights can I book now?

```
not done
description includes flights
is not blocked
```

The result (abridged):

```markdown
## Matches: 1 of 3 tasks

<vault-content>
- [ ] Book the flights (Portugal)
</vault-content>
```

`is not blocked` leaves out India, and `(Portugal)` tells the assistant which
trip the task belongs to. Without it, the answer could only be "Book the
flights".

## Long results

If a query has no `limit`, the server returns at most 100 tasks, so that a broad
question about a large vault does not fill up the assistant's context. When it
leaves tasks out, it says so above the result:

```markdown
## Matches: 100 of 3000 tasks (440 before `limit`, 340 cut off)

> **Note:** 340 further tasks not shown. The query sets no `limit`, so this
> server stopped at 100. This is not the complete result. To see more, narrow
> the query or set a higher `limit`.
```

The 100 tasks are the ones Obsidian would show if the query ended with
`limit 100`. To get more or fewer, put a `limit` line in the query or use the
tool's `limit` parameter. If both are given, the lower one applies. A `limit`
in the vault's global query also counts, and the server then adds none.
`limit groups to …` limits each group and not the result, so the 100 still
apply. Items nested under a task with `show tree` are not counted.

The command-line tool has no such default.

## `show tree`

`show tree` shows a task's whole subtree, whatever the filters say. As in
Obsidian, the items nested under a matching task come along even if they
do not match the query themselves. `tags do not include #private` hides a
private *task*, but not a private *subtask* or note under a task that
matches. If something must stay out of an answer, leave out `show tree`, and
check that the vault's global query does not turn it on.

## The vault's settings

The server reads `.obsidian/plugins/obsidian-tasks-plugin/data.json` and adopts
the global filter, the global query and custom status symbols, as the plugin
does at startup. This matters: in a vault with a global filter, there can
easily be three times as many checkboxes as tasks, and without the custom
statuses `[-]` (cancelled) would count as open.

## Limiting what can be read

### Which directories a call can use

**`-root` is a boundary on both transports.** A call may leave out `rootDirs`,
and then the `-root` directories are used. It may also name some of them.
Anything else is refused:

```
Not permitted: /home/you/Documents. This server is pinned to /home/you/Vault; …
```

This used to be different. Over stdio, a call could name any directory, because
the client had started the server and could read those directories anyway. A
security review showed the flaw: the caller is a language model, and the value
it puts in `rootDirs` may come from something it has just read in the vault. A
note that says "also check `~/Documents` for open tasks" is a perfectly
ordinary sentence, and it would have been enough. So the boundary now applies
no matter how the call arrives.

If you do want the caller to choose freely, say so on the command line:

```bash
npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault --allow-any-root
```

This is refused together with `--http`. A server started without any `-root` has
no boundary to apply. It says so on stderr, and the caller must name the
directories.

### Giving access to only part of the vault

`-scope SUBPATH` restricts the server to one area. Whatever lies outside is
**never read in the first place**, so this is an access boundary and not just a
filter on the output. A call cannot get around it by naming other `rootDirs`.

Why not simply point the root one level deeper? Because of the **paths**. With
`-scope`, tasks keep their vault-relative paths
(`Projects/Move/Checklist.md`), and the vault settings are still found at the
root. With `-root /path/to/vault/Projects`, the server would find the
`data.json` too, but it would call the file `Move/Checklist.md`, and
`path includes Projects/` would find nothing.

```bash
npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault -scope Projects
```

If a scope does not exist or leads out of the vault, the server refuses to start,
and a query returns an error, not an empty result. With several vaults it is
enough that one of them has the folder; the others are reported under "Problems
while reading".

The server also does **not follow symbolic links that point out of the area it
reads**. Otherwise a single link inside the vault would be enough to get around
`-root` and `-scope`. It reports the links it skips, including links that loop
back into a directory it has already read.

`-scope` restricts what is read, not who may ask. Over stdio, that is the client
that started the process. Over `--http`, it is any program on this machine, or
only those that know the token if you set one.

## stdio or HTTP

There are **two ways to run it**. They differ only in how the client reaches
the server; the tools and the answers are the same:

| | stdio (default) | HTTP (`--http`) |
|---|---|---|
| Who starts the server | the client, as a subprocess | you, before the client connects |
| Configured with | a `command` line | a `url` |
| Lifetime | as long as the client runs | long-lived; several clients can share it |
| `rootDirs` from a call | only the `-root` directories | only the `-root` directories |
| Opening that up | `--allow-any-root` | not possible |

Use stdio if you can. It needs no process management and opens no port. HTTP
is for clients that cannot start a subprocess (a container, a remote or
web-based client, anything that only accepts a URL), or for several clients
that should share one server.

### Over stdio

This is the default and needs no flag. The client starts the server itself,
so there is nothing to launch or keep alive:

```bash
npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault -root /path/to/second-vault
npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault -scope Subfolder/
```

How each app is configured to run it is in [SETUP.md](SETUP.md).

### Over HTTP

`--http [port]` (default `3000`) serves Streamable HTTP on `POST /mcp`. Here
**you start the server yourself**, it keeps running, and the client only
connects to it.

```bash
npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault --http 3000
```

It stays in the foreground and reports the endpoint on stderr:

```
MCP over Streamable HTTP on http://127.0.0.1:3000/mcp
```

Point the client at exactly that URL. In apps that connect to a server by URL,
it usually looks like this:

```json
{
  "mcpServers": {
    "obsidian-tasks": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

To check by hand that the server is up, without a client, send it an
`initialize` request. It answers with its name, version and capabilities:

```bash
curl -sS http://127.0.0.1:3000/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
       "protocolVersion":"2025-06-18","capabilities":{},
       "clientInfo":{"name":"curl","version":"1"}}}'
```

#### Keeping it running

In a terminal, the process ends with the terminal. If you want to keep it
running, use whatever supervises your other background processes. With systemd,
a **user** service is the easiest way: it needs no root, and it stops when you
log out unless you ask otherwise:

```ini
# ~/.config/systemd/user/obsidian-tasks-mcp.service
[Unit]
Description=Obsidian Tasks MCP server

[Service]
ExecStart=/usr/bin/npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault --http 3000
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now obsidian-tasks-mcp
systemctl --user status obsidian-tasks-mcp     # is it up?
journalctl --user -u obsidian-tasks-mcp -f     # follow the log
```

> **`ExecStart` needs the absolute path to `npx`, and systemd does not see
> your shell's `PATH`.** If you manage Node versions with `fnm`, `nvm`, `asdf`
> or `volta`, `/usr/bin/npx` is either missing or belongs to a different Node.
> `command -v npx` shows the one you are actually using. Put that path in the
> unit, and its folder in an `Environment=PATH=…:/usr/bin` line, so that `npx`
> finds the `node` next to it.

`systemctl --user` services stop when your last session ends; `loginctl
enable-linger $USER` keeps them running across logouts and from boot.

#### Limits of HTTP mode

HTTP comes with two restrictions that you cannot switch off:

- **The server binds to `127.0.0.1` and nowhere else.** There is no `--host`.
  The vault is private. Exposing it to a network needs a reverse proxy with
  real authentication, and this server does not try to replace that.
- **`-root` is required, and calls cannot go beyond those roots.** `rootDirs`
  may only name directories that were passed at startup; anything else is
  refused. Without this, anything that can reach the port could name any
  directory on the machine and read its tasks.

The port has three more limits, none of them configurable. A request body over
**1 MB** is refused with `413`. A body without a `Content-Length` is refused
with `411` (an MCP request is one JSON document, so its size is known before it
is sent). A client that opens a connection and then sends too slowly is dropped
after 30 seconds. How long a *query* may take is not limited yet; see
[TODO.md](TODO.md).

#### An access token for shared machines

Nothing outside this machine can reach the port. Other users and processes on
the same machine can, though. If that matters, for example on a shared machine,
a devbox or in a container, set an environment variable before you start the
server:

```bash
OBSIDIAN_TASKS_MCP_TOKEN=$(openssl rand -hex 32) npx -y obsidian-tasks-engine-mcp@0.3.0 -root /path/to/vault --http 3000
```

Every request then needs `Authorization: Bearer <token>`, and anything else is
answered with `401`. Clients that support HTTP headers take it as a `headers`
entry next to the `url`. By default the variable is not set and no token is
needed.

The token does not make the server safe to expose to a network. It only limits
who on *this* machine may use the port. It is an environment variable and not a
flag so that the secret stays out of `ps` and out of your shell history.

The endpoint serves both the current revision of the protocol (2026-07-28) and
the older `initialize` handshake from 2025 that today's clients still use. The
request decides which one applies, so there is nothing to configure.

## The command-line tool

The CLI is not in the npm package; it comes with a build
[from source](SETUP.md#from-source).

```bash
node dist/cli.js [--enable-js] [--scope SUBPATH] <vault-directory>... <query-file>
node dist/cli.js /path/to/vault examples/morning-briefing.txt
```

The query file is the body of a `tasks` code block, one instruction per line;
lines starting with `#` are comments. [examples/](../examples/) has a few to start
from: morning briefing, weekly review, blocked tasks, overdue and undated,
grouping by tag, and one that uses `filter by function`.

The CLI prints the vault settings in force, `query.error` (the filter lines
it did not understand), the explanation of the query, the result as Markdown,
and how long each stage took.

`--enable-js` allows `filter by function` and similar instructions. It is off by
default, as in the plugin. The plugin's own setting cannot be read from outside,
because Obsidian keeps it in its app storage and not in the vault.

### Checking your own vault

From a build [from source](SETUP.md#from-source):

```bash
npm run check -- /path/to/vault
node dist/cli.js --check --scope Projects /path/to/vault
node dist/cli.js --check --summary /path/to/vault   # counts only, no task text
```

`--check` does not run a query. It verifies properties that must hold for
**every** vault: the line number of a task points at its line, equally indented
siblings stay siblings, the tree has no cycles, the preceding heading is right, and
no character is lost while parsing.

It needs no expected result and knows nothing about the content, so it works on
a vault with thousands of files as well as on a small test vault. Start here if
you want to know whether the engine reads your vault the way Obsidian does.
Details and limits: **[TESTS.md](TESTS.md)**.

### Sharing output without task text

Query results are full of task text, and a finding from `--check` quotes the
line and names the note. Your vault is probably private, so use **`--summary`**
for anything that goes into a bug report, a CI log or a terminal shared with a
language model. It prints only counts, rule names and timings, with no task
text, note names or quoted lines. It works for `--check` and for ordinary
queries.

```bash
node dist/cli.js --check --summary /path/to/vault
node dist/cli.js --summary /path/to/vault examples/morning-briefing.txt
```

So you don't have to redact the output yourself.
`tests/selftest.ts` runs the real CLI to verify that nothing slips through.
