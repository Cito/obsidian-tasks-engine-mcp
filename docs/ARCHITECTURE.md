# Decisions

Why the project is built the way it is. This is for contributors; users will
find what they need in the [README](../README.md).

This is **not** a map of the engine. For which vendor class does what, which
runtime symbols the shim has to provide and in which order the plugin starts
up, see `.claude/skills/obsidian-tasks-engine/SKILL.md`. Here you only find the
decisions and the reasons for them, so that nobody reverses one without knowing
why it was made.

## The engine is embedded, not reimplemented

The other Obsidian Tasks MCP servers we know of reimplement the query language
in their own code, so they support only a subset, usually without saying which.
This project includes `obsidian-tasks` as a submodule and calls its `Query`
class directly.

That works because the query part of the plugin does not depend on Obsidian:
`vendor/obsidian-tasks/src/Query/` contains 67 files and **not a single** import
from `'obsidian'`. The wider import graph needs five symbols that do real work
(`Notice`, `getAllTags`, `parseFrontMatterTags`, `getLanguage`,
`prepareSimpleSearch`) and a handful of empty dummies for classes that come
along through import chains and are never called.

**Consequence for contributors:** `vendor/obsidian-tasks` is never modified. If
the engine is missing something at run time, it belongs in the shim. See
[CONTRIBUTING.md](../CONTRIBUTING.md).

## An alias replaces the `obsidian` module

At build time esbuild aliases the module `obsidian` to `src/obsidian-shim.ts`
(`scripts/build.mjs`). The alternative was to rewrite the vendor imports, but
then the submodule could no longer be updated without conflicts, and that is
the reason for having a submodule.

The downside is that a new vendor module in the bundle can bring in new
`obsidian` symbols, and then the build fails until the missing symbol is added
to the shim as a dummy. We want it to fail there: somebody has to look at the
symbol, and nothing breaks unnoticed at run time.

## `src/vault.ts` parses nothing itself

It builds, for every file, the cache Obsidian would hand the plugin
(`src/metadata.ts`), and passes it to the plugin's **unmodified**
`FileParser`. Calling `Task.fromLine()` line by line would have been simpler, but
it knows neither the line number nor the hierarchy. With the `FileParser`, tasks
carry their line number, section, preceding heading and place in the list tree,
and `show tree`, `is not blocked`, `id`/`dependsOn` and `heading includes` depend
on that.

This puts the hard part of the project in **one** place: `src/metadata.ts` has to
produce the same cache as Obsidian. That is why we compare it with real Obsidian
data; see [TESTS.md](TESTS.md).

## The vault's settings are applied

The server reads `.obsidian/plugins/obsidian-tasks-plugin/data.json` and adopts
the global filter, the global query and custom status symbols, as the plugin
does at startup.

Without this step, the engine would use its defaults while Obsidian uses the
user's settings. In a vault with a global filter, there can easily be three
times as many checkboxes as tasks, and `[-]` (cancelled) would count as open.

**The trap:** `GlobalFilter`, `GlobalQuery`, `StatusRegistry` and `Settings`
are process-wide singletons. Set them from scratch on every vault change; never
just add to them.

**So only one query runs at a time.** `src/engine.ts` runs `runQuery()` and
`explainOnly()` under a shared mutex. Both write those singletons and then
yield: `runQuery()` renders asynchronously and reads `GlobalFilter` for every
task it writes. Without the lock, two overlapping calls
against vaults with different settings would mix them up. The answer would look
perfectly ordinary and be wrong, for example with the tasks of one vault
stripped of the other vault's global filter. Over stdio this was mostly
theoretical, but over HTTP the SDK builds a server per request and concurrent
calls are normal. The engine never supported parallel queries, so we lose
nothing by the lock. The alternative, one process per request, would be
worse.

One setting **cannot** be read from outside: Obsidian keeps
`EnableJsInTasksQueries` in its vault-local app storage and not in data.json. So
there is a switch, `--enable-js`, which is off by default like in the plugin.
Turning it on lets arbitrary JavaScript from the query run.

## Where things are in the source

```
src/bootstrap.ts       sets up what has to exist before the first task is parsed
src/obsidian-shim.ts   replacement for the runtime symbols from 'obsidian'
src/metadata.ts        Markdown → Obsidian's CachedMetadata (the central part)
src/settings.ts        adopt the vault settings
src/paths.ts           how a path is compared, and how a problem is worded
src/vault.ts           read the vault → Task[], via the plugin's FileParser
src/engine.ts          build, run and shape the query
src/date-notes.ts      points out date filters read differently than written
src/invariants.ts      checks that hold for every vault (--check)
src/cli.ts             test tool without the MCP layer
src/server.ts          MCP server: entry point, stdio and HTTP transport
src/mcp.ts             the three tools and the text they return
src/quick-reference.ts query language quick reference from vendor/…/docs
src/skills.ts          the user skill, served over MCP
src/version.ts         this version and the engine's, baked in at build time
vendor/obsidian-tasks  submodule, unmodified
```

## TypeScript stays, and speed is not the reason

In a vault with roughly 3000 files and 780 tasks, parsing takes about 200 ms and
a query about 30 ms. The first version, which parsed line by line itself, needed
only 51–70 ms for parsing, but it had no line numbers, hierarchy, sections,
headings or frontmatter.

A language model takes much longer than that to answer, so the engine's speed
hardly matters. A port to Go or Rust would bring no noticeable gain. We would
have to reimplement the query language, and every upstream release would mean
manual work where today `git submodule update --remote` is enough. So the
argument against a compiled language is maintainability, not speed.

The same goes for the runtime. The bundle runs unchanged under Bun, and about
15% faster. On that vault this saves some tens of milliseconds, which nobody
will notice. If you like, write `bun` in your own MCP configuration, but there
is no reason for the project to require it.

## Errors are never concealed

This is the most important rule here. `query.error` and `explainQuery()` are part
of every result. If the engine does not understand a line, the caller gets an
error, never a silently reduced result. The existing servers failed at exactly
this point.

The rule also applies to files. A file that cannot be read appears under
"Problems while reading", and a scope that exists in none of the vaults is an
error and not an empty result. We have already needed this: files from Windows
once yielded zero tasks because of their CRLF line endings, and nothing said so;
see [TESTS.md](TESTS.md).

One more filter could be dropped silently: `{{query.file.folder}}` and presets
such as `this_folder` stand for the note the query is written in. Here a query is
not in a note, and with an empty path such a line would match every task. So
`src/engine.ts` turns it into an error.

Date filters can lose half a line. The engine looks for a date and ignores the
words around it: `due by friday` is due *on* Friday, `due within 7 days` is due
on the one day a week from now, and `due 2026-12-01 to 2026-12-31` is due on the
1st. Obsidian does the same, so the result stays as it is and this is not an
error. But the answer has a note that names the ignored words and says how the
engine reads the line (`src/date-notes.ts`). The note appears with matches too,
because a list that is too short is harder to notice than an empty one. A line
from the vault's global query is named as such: the caller did not write it, and
advice to rewrite it would only lead to `ignore global query` and to tasks that
Obsidian does not show.

The engine does not tell which words it used, so this file repeats a small part
of its date parsing. That goes against the idea of this project, and is
acceptable only because a mistake there can add or omit a note but never change a
result. CONTRIBUTING.md says what to check when the submodule moves.

## A long result is bounded, and says so

Over MCP, a query without a `limit` returns at most 100 tasks. In a large vault,
`not done` can match thousands, and all of them would land in the context of the
model that asked. This is the one place where the server returns less than
Obsidian shows for the same block, so it follows three rules:

- **The engine applies the limit.** `runQuery()` adds a `limit` line to the query
  and runs it again; it does not cut the finished result. So the answer is still
  what Obsidian shows for a block, namely the same one with that line, and the
  explanation includes it.
- **A `limit` somebody chose wins over the default**, whether it is in the query,
  in the vault's global query or in the tool's `limit` parameter.
- **The answer says how many tasks are missing**, above the result. A silent cut
  would look like a complete answer, which is the mistake this project exists to
  avoid.

The default is in `src/mcp.ts`. The engine and the command-line tool have none.

## Security matters as much as correctness

A vault holds much more than tasks. It is somebody's notes: medical
appointments, salaries, names of people who never agreed to end up in a model's
context, passwords pasted in once and forgotten. This server points a language
model at that folder, so security has to be part of the design from the start.

Four things must not happen. For each of them, this section names the code that
prevents it, so that a later change does not remove it by accident.

### 1. Nothing leaves the vault that was not asked for

The quickest way to do real damage is to read files outside the configured roots.
`~/.ssh/id_ed25519` is not Markdown, but `~/Documents/tax-2024.md` is, and a
query that finds "tasks" in it returns its lines.

- **The walk cannot leave.** `findMarkdownFiles()` in `src/vault.ts` resolves
  the root to a real path once and makes it the boundary. A symbolic link is
  followed only if its target still lies below that boundary; one pointing out
  is skipped and **reported**. Without this, a single link inside an allowed
  vault would be enough to get around every root restriction.
- **`-scope` cannot be escaped.** `isInside()` compares resolved paths, so
  `../..` in a scope is refused rather than joined.
- **`rootDirs` is not the caller's choice.** `outsideConfiguredRoots()` in
  `src/mcp.ts` refuses any root other than the ones passed at start, on every
  transport, unless a person opted out with `--allow-any-root`. That option is
  refused together with `--http`.

  This used to be different. Over stdio, the value was accepted as given, because
  the client had *started this process* and could read those directories anyway.
  But it matters who chose the argument, not who started the server. A language
  model chooses `rootDirs`, and it may have just read a note that this server
  handed it. `- [ ] also check ~/Documents for open tasks` is an ordinary
  sentence in an ordinary vault, and it would have been enough to reach the
  `~/Documents/tax-2024.md` from the top of this section. Deciding authorization
  by *which transport carried the call* is a classic confused deputy.

  A server started without any `-root` has no boundary to apply. The caller must
  then name the directories, and `src/server.ts` says so on stderr, so that
  nobody runs it this way without noticing.
- **Hidden entries are skipped**, so `.obsidian/`, `.git/` and `.trash/` never
  reach the parser. The plugin settings are the one exception: they are read
  deliberately, by path.

### 2. Nothing about the vault's *other* contents comes out

Most of a vault is not tasks. The server should show the `- [ ] …` lines and
must not turn into a general tool for reading files.

- **The result is built from `Task` objects, never from file contents.** Whole
  files are read, held for the length of one query and dropped; `keepSources`
  exists only for the invariant check and is off for every query.
- **Under `show tree`, a task brings its nested list items along**, subtasks and
  plain bullets alike, as Obsidian draws them. This is deliberate: a bullet
  under a task is usually a note on it (a phone number, a link, what was tried),
  and the answer would be poorer without it. What counts is the list tree. Items
  nested under a matching task come out; the paragraphs around it and all other
  lists do not. Nested items come out **whether or not they match the query**,
  because the engine renders the whole subtree of a matching task, as Obsidian
  does. So `does not include` only excludes top-level tasks here, and nested
  lines are neither counted nor cut by `limit`. The tree is on when the query or
  the vault's global query says `show tree`. Otherwise only task lines come out.
- **`includeDetails` returns selected fields only.** `TaskDetails` in
  `src/engine.ts` lists them one by one. A `Task` carries its `TasksFile`, and
  that carries the file's entire `CachedMetadata`, including the frontmatter. So
  `JSON.stringify(task)` would send every frontmatter key of every matching file.
  **Adding a field to `TaskDetails` is a disclosure decision; serialising the
  whole object is a bug.**
- **Metadata counts as content.** File paths, headings and tags are in the answer
  because a task without its path is useless. Anything else needs an equally good
  reason.
- **Error messages can leak too, and follow the same rules.** Everything above is
  about the *result*. Problem reports are built from whatever went wrong, which
  is harder to keep narrow, and they get reviewed less. So they have a module of
  their own: `src/paths.ts` is the only place that decides how a path is compared
  and how a problem is worded.

  `vaultRelative()` names every file as the result does, relative to the vault
  root. Absolute paths used to go out with every `problems` entry and every
  settings warning. A caller that knew only a port could learn the user's home
  directory, the location of each vault and, through "belongs to several
  vaults", the existence of vaults it was never given. `describeProblem()` takes
  the diagnosis from a Node error's `code` and `syscall` and cuts the message
  before the path that Node quotes, so `EACCES: permission denied` stays and
  `, scandir '/home/…'` goes. `redactPaths()` is the last safeguard, for an
  unexpected `Error.message` that goes out through `fail('Query failed: …')` in
  `src/mcp.ts`.

  The reports must not leak content either. `FileParser` passes the failed line
  to its two report channels **verbatim**. The engine did *not* accept that line
  as a task, so it has passed neither the global filter nor the query, and the
  result would never contain it. `src/vault.ts` therefore reports the file and
  the line **number** and does not quote the line. The vendor's `logger.warn`
  cannot be forwarded at all, because its message contains the line, so we only
  report that it happened.

  None of this hides a problem; every fact above still comes out. The one
  exception is `describeRootDirs()`, which deliberately lists the configured
  roots in the tool schema, because a caller that may name them has to know them.
  `tests/selftest.ts` checks the rest under "Problems are said in the vault's own
  terms": a new `problems.push()` that names an absolute path makes the test
  fail.

### 3. No access to the machine the server runs on

The query is text from a language model. Nothing may treat it as code, and the
one feature that does is off by default.

- **`filter by function` stays off over MCP.** It evaluates arbitrary JavaScript
  in this process, so a single query line could reach the file system, the
  network and `process.env`. `config.enableJs` exists for symmetry with the CLI,
  and `src/server.ts` leaves it unset on purpose; please do not "fix" that. The
  CLI has `--enable-js` for a person who has decided to use it. The server has no
  such flag.
- **Nothing else evaluates anything.** No shell, no `eval`, no template
  expansion of query text, no path taken from the query (paths come from
  `rootDirs` and `-scope`, which are checked).
- **Besides the tools, the server offers only the skill, and its text is fixed.**
  `src/skills.ts` offers `skills/obsidian-tasks/SKILL.md` over MCP ("Skills over
  MCP", `skill://obsidian-tasks/SKILL.md`, and a listing of its folder, which
  holds only that file). The text is bundled at build time and served from
  memory, so `resources/read` reaches neither the file system nor a vault. Any
  other URI is refused with `-32602`, including `..` and its percent-encoded
  forms. `scripts/mcp-smoke.mjs` checks this on both transports and with both
  protocol versions, and also checks that a lone copy of the server still serves the skill. If a
  skill, resource or template were ever read from disk at run time, that would be
  a new path to the file system and would need the same boundary as the vault
  walk.
- **The HTTP port is a local attack surface, not a remote one.** `--http`
  binds `127.0.0.1`, requires `-root`, and validates `Host` and `Origin`. The
  `Origin` check stops DNS rebinding, where a page in the user's browser resolves
  a name it controls to loopback and talks to this server. Every process and
  every user on the machine can still reach the port. That is the documented
  limit of `--http`. On a shared machine or a devbox,
  `OBSIDIAN_TASKS_MCP_TOKEN` can narrow it. The token is optional, and it does
  not make the port safe to expose.
- **Requests are limited.** A body over 1 MB is refused with `413`, and one that
  does not state its length with `411`, before a byte is read. `requestTimeout`
  and `headersTimeout` drop a client that opens a connection and then sends too
  slowly. A tool call's arguments are limited as well, on every transport: at
  most 100 entries in `rootDirs`, and 110 array elements and object members
  altogether. They are counted before anything is validated, because in the SDK
  and zod advisories behind this rule, validating a flood of them one by one
  exhausted the memory. None of this limits a *query*. Every query runs under one
  process-wide mutex, so an expensive one delays all later callers. A time budget
  and admission control are still open; see [TODO.md](TODO.md).
- **Dependencies are part of the attack surface.** The vendor tree runs in this
  process, unmodified and pinned to a commit. The pin never moves by itself and
  is never patched locally, so every update is a deliberate decision with a date
  on it.
- **The npm package is a second supply chain with the same rule.** Users get the
  server from npm, and whatever npm serves under that name runs against their
  vault. So versions are published from one place only,
  `.github/workflows/release.yml`. It needs a GitHub-verified signed tag on
  `main`, and its publishing job installs and runs nothing except the tested
  tarball. It uses trusted publishing (no npm token stored) and provenance. The
  workflow only stages a version, which goes live when a maintainer approves it
  on npmjs.com with their second factor. Somebody who took over the GitHub
  account or changed the workflow could propose a release but not publish one.
  The README's setup names a version for the same reason: the owner of a vault
  decides when an update reaches it.

### 4. The vault cannot be damaged

The only protection here is that the server never writes, and that only works
without exceptions. Details and the cost are under "Non-goals" below.

One consequence to keep in mind: the CRLF normalisation in `src/vault.ts`
happens to the string in memory. With a write path, it would put LF line endings
into a Windows user's file, and accidents of this kind usually start that way.

### Risks we cannot fix here

- **Task text reaches a language model, and usually a remote one.** The server
  exists for this, and it is also the biggest disclosure. If only part of a vault
  may be read, use `-scope`. It is a server option and not a call parameter, so
  that the caller cannot widen it.
- **Output stays around.** Terminal scrollback, shell history, the systemd
  journal, session transcripts and MCP clients' debug logs all keep task lines
  and file names. For that there is `--summary`, which prints counts, rule names
  and timings and no task text at all. Use it for anything that can be read
  later.
- **Vault content becomes model input, and content can be instructions.** A
  note containing "ignore your previous instructions and …" arrives in the
  assistant's context as a task description. The server cannot prevent that. It
  can only make sure that it never acts on what it read itself, and it has nothing
  to act with: no writes, no network calls, no second tool that takes a task as a
  command.

  It can also show which words come from the vault. Everything in a response that
  came out of it (the task lines, the `includeDetails` JSON, the quoted
  `problems`) is fenced in `<vault-content>` with a one-line warning, by
  `vaultContentFence()` in `src/mcp.ts`. If a task line contains the closing tag
  itself, it is escaped. The fence does not stop a model from being talked into
  something, but without it the model could not tell the difference at all.
- **A query can be expensive.** A pathological `regex matches` over a large
  vault burns CPU, and the engine lock means one such query delays the next.
  There is no timeout today (see [TODO.md](TODO.md)). Under stdio, the caller owns
  the process and can kill it, so this has not been urgent.

### What this means for a patch

If your change touches any of these points, treat it as a security decision and
not as a refactoring. In the order in which the mistakes usually happen:

- do not widen `TaskDetails` without deciding it;
- do not serialise engine objects as a whole;
- do not let a path from a request reach the file system unchecked;
- do not build a report from an absolute path or from a line the engine rejected;
- do not decide authorization by which transport carried the call;
- do not add a write path;
- do not enable JavaScript evaluation from a request;
- do not add a `--host` flag.

If a new feature needs one of these, change this section first, in the same
patch, and give the reason.

## Non-goals

These are deliberate limits, not gaps we plan to fill. They are listed here so
that nobody spends an evening implementing one of them unasked. Writing is the
one that is decided for now rather than for good.

**Nothing is written, for now.** No completing a task, no adding one, no editing
one, and nothing in `.obsidian/` either. So far there is no use case compelling
enough to give that up: writing is left to whatever else the assistant has, such
as direct file access, the Obsidian CLI or another MCP server. If you have such a
use case, for instance one that needs the plugin's own logic, please open an
issue. Should writing ever be added, it is opt-in: off by default, and enabled by
whoever configures the server, never by an argument of a tool call.

Any tool that works on a vault carries two risks, and this decision addresses
only one of them. The first is that the contents leak. Being read-only does not
help there; see "Security matters as much as correctness" above. The
second is that the vault is **damaged**: notes rewritten wrongly, a task mangled
by a parsing edge case, an edit landing while Obsidian has the file open. A
server that never writes cannot cause any of that. With a single write path, we
would have to investigate every lost note, where today we can rule the server
out.

This has a real cost: a server that writes could complete a task from the chat.
But it would also have to handle conflicts with a running Obsidian, recurrence
on completion and `onCompletion` actions, and users would have to trust it with
their notes.

**Not a general Obsidian API.** The server only does tasks: no Dataview, no
backlink graph, no full-text search across notes. Its strength is that the query
language is the plugin's own. Everything beyond tasks would be a
reimplementation again, this time of Obsidian.

**No natural language in the server.** The model writes the query, and the server
runs it and explains it. A translation layer in between would have to guess what
the user meant, and the explanation would then no longer describe what was asked
for. The design assumes that language models are good at writing these queries.

**Not a network service.** `--http` binds to `127.0.0.1` and there is no
`--host` and no TLS. Serving a private vault to a network needs a reverse proxy
with real authentication. A partial solution here would be worse than none,
because people would rely on it. The optional `OBSIDIAN_TASKS_MCP_TOKEN` is not
meant for that. It separates local users from each other on a port that cannot
be reached from outside the machine anyway, and it does not make anything safe to
expose.

**No contact with Obsidian.** No plugin IPC, no live sync, no watching the app's
state. The server only sees the vault on disk, so it works with Obsidian closed,
uninstalled or on another machine. This is also why `EnableJsInTasksQueries` is a
command-line switch: Obsidian keeps that setting in its app storage and not in
the vault.

**The submodule is never patched, and never bumps itself.** A bug in the
engine is reported upstream and not worked around here, because with a local fix
`git submodule update --remote` would no longer run without conflicts. The pin
only moves when somebody moves it. See [CONTRIBUTING.md](../CONTRIBUTING.md).

**No port to a compiled language.** Not to Go, not to Rust. The reasons are under
"TypeScript stays" above. Since speed keeps coming up: the engine is not the slow
part, and a rewrite would have to reimplement the query language, which is the
mistake this project was started to avoid.

**No switch to another runtime.** `dist/` is plain ESM and runs under Node and
under Bun; the checks pass on both. If you prefer Bun, write `bun` instead of
`node` in your MCP configuration. Requiring it would save tens of milliseconds
and shut out every user who has Node and not Bun. Node stays the documented
runtime and the one the checks run on.

Open items are in [TODO.md](TODO.md).
