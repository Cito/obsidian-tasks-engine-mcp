# TODO

What is still open. The list is written in the **Obsidian Tasks format**, so it
is also an example of what the server reads: priorities, tags, dependencies,
recurrence, created and done dates, cancelled tasks. How to query it is at the
bottom.

Priorities, highest to lowest: 🔺 ⏫ 🔼 (nothing) 🔽 ⏬.

## The project

- [x] Decide about npm. Decided 2026-12-21: an npm package, so that setting the server up is one `npx` line instead of clone and build. It holds the bundle and has nothing to install, since the bundle contains all dependencies; the third-party notices are beside it. It is published only by `.github/workflows/release.yml`, from a signed tag on `main`, with provenance. Assembled by `scripts/package.mjs`, checked by `npm run test:package` #maintenance ⏬ ➕ 2026-09-12 ✅ 2026-12-21

## The server

- [ ] A `vault_info` tool, so an assistant can see the configured roots, the global filter and the custom statuses without first running a query. Today that information only comes with a result #mcp 🆔 vault-info 🔼 ➕ 2026-09-12
- [ ] Count the bytes of a request body instead of trusting its stated length. Today a body without a `Content-Length` is refused (`411`). That closes the chunked-request hole, but it would also refuse a legitimate client. No MCP client sends such a request today, but no rule forbids it. A byte counter ahead of the SDK's own reader would accept it and still stop at the limit; the difficult part is counting without consuming what the SDK is about to read #mcp 🔽 ➕ 2026-09-12
- [ ] Offer the quick reference as an MCP resource as well as a tool, for clients that pre-load resources and would then have the syntax in context without spending a call #mcp 🔽 ➕ 2026-09-12
- [ ] Named roots (`-root work=/path/to/vault`), so answers spanning several vaults can say which one a task came from. The names have to be reported somewhere before they are worth giving #mcp ⛔ vault-info ⏬ ➕ 2026-09-12
- [ ] Semantic search over task descriptions, for what `description includes` and `regex matches` cannot find: "anything about the backup", when the task says "test restoring the NAS snapshot". This is only an idea. It conflicts with four of the boundaries in [ARCHITECTURE.md](ARCHITECTURE.md), and those have to be settled before any code #mcp #engine 🔽 ➕ 2026-09-12
    - **Not as a new instruction in the query language.** A `description similar to …` line would be the first instruction Obsidian does not understand, so a query could no longer be pasted into a note. It would also have to live in the engine, which is never patched. A separate, optional parameter of `query_tasks` avoids both (say `similarTo: string`, with `limit`), applied *after* the Tasks query has run. The query still decides which tasks are eligible; the similarity only orders them and cuts the list. It depends on the result budget above, which it would share.
    - **Ranking instead of a threshold.** A cosine cut-off that works for one embedding model and one language fails for the next, and the result would then be empty without a word. Order by similarity and show the top N with their scores; a threshold, if ever, as an explicit second parameter.
    - **Where the vectors come from: pluggable, and off by default.** (a) An OpenAI-compatible `/v1/embeddings` endpoint (llama.cpp's `llama-server`, Ollama, LM Studio or a hosted API), configured by URL and model on the command line, never per request. (b) A small local model in-process via `node-llama-cpp`, e.g. EmbeddingGemma-300M, which is fast enough on a CPU for task-length strings. (a) adds no dependency but is a network call, which "no network calls" in the risk section rules out today; (b) keeps everything in the process but adds a heavy optional dependency. Either way the section on risks has to be changed in the same patch, and a remote endpoint means task text leaves the machine a second time, to a second party.
    - **Embed tasks, not files.** Vectors per task line, cached by a hash of the description and the model name, computed only for the tasks the query already let through, so `-scope` and the filters bound the cost as well as the disclosure. Compute them before the engine lock is taken, so a cold cache does not stall other callers; the query time budget has to count this time too. Mind the model's prompt conventions: EmbeddingGemma expects different prefixes for queries and documents, and results degrade noticeably without them.
    - **Reusing an existing search index such as [qmd](https://github.com/tobi/qmd).** Tempting, since a vault indexed by qmd already has embeddings, but a poor fit: its vectors belong to chunks of whole notes, so every task in a chunk would get the same score; its SQLite schema is internal and changes with its releases; and it indexes the entire vault, so reading it would bypass `-scope`. The model can reasonably be shared, but not the index: the same GGUF file for (b), or the same local endpoint for (a). Pre-selecting files with qmd's own MCP server and then running a Tasks query over them is possible as well, but an assistant can already combine those two tools without any change here.
- [ ] Tasks-aware writing, only if a compelling use case turns up. Writing is off the table for now (see [ARCHITECTURE.md](ARCHITECTURE.md), "Non-goals"); this records what it could look like. A plain edit only ticks the box, while the plugin also adds the done date, creates the next occurrence of a recurring task and follows custom statuses and `🏁 delete` #mcp #engine ⏬ ➕ 2026-12-22
    - **Preview first.** A tool such as `preview_task_completion` takes `filters` that match exactly one task, plus an optional target status, and returns note, line number, old line, new lines (possibly none) and the date used. The assistant writes the change after checking that the old line still matches, and keeps the file's line endings. The server writes nothing.
    - **Opt-in.** Off by default, enabled in the server's start command, never by a tool-call argument; without the switch the tool is not listed.
    - **Before it can be trusted:** comparison cases captured from Obsidian, with a fixed "today". A server that writes itself would in addition need atomic writes and a way to handle notes Obsidian has open.

## The engine and the vault

- [ ] Cache parsed files, keyed on modification time and size. Every query re-reads the whole vault (about 200 ms for 3000 files); under `--http` the process is long-lived and the same query repeats. Invalidation has to be a `stat` per file, never a timer, because a cache could otherwise serve a stale task without anybody noticing #engine ⏫ ➕ 2026-09-12
- [ ] A time budget for a single query, with a message when it runs out. A pathological `regex matches` over a large vault burns CPU, and the engine lock means the next caller waits for it; under `--http` nobody owns the process the way a stdio client does. The transport already limits body size and socket timeouts, but that only covers the cost of *arriving*, not the cost of running. The answer has to say that the query was stopped, not return a short result #engine #security ⏫ ➕ 2026-09-12
- [ ] Admission control for `--http`, beside that budget. Every query runs under the engine lock, one at a time, because the plugin's settings are process-wide singletons. So a slow query delays not only its own caller but every later one, and an HTTP client can queue without limit. A request that waits too long for the lock has to be refused while it is still waiting, with a reason. The budget above bounds one query; this bounds the queue behind it #engine #mcp 🔼 ➕ 2026-09-12
- [ ] Exclusions: skip `.trash/`, template folders, or whatever an ignore file names. Today everything under the root is parsed #engine 🔼 ➕ 2026-09-12
- [ ] Grow `examples/` until every family of filters appears at least once. The self-check parses them, so an instruction that upstream renames or drops is reported. The more examples there are, the more a submodule bump can reveal #tests 🔼 ➕ 2026-09-12

## Standing duties

These come back regularly. They only produce a report; nothing here is updated
automatically.

- [ ] Check whether the submodule pin is behind upstream, and whether the version named in the README still matches #maintenance 🔁 every 3 months 📅 2027-03-12
- [ ] Check whether the MCP specification has a new revision, and whether the SDK has followed it #maintenance 🔁 every 6 months 📅 2027-03-12
- [ ] Check whether the oldest supported Node has reached its end of life (Node 22: 2027-04-30). If so, raise the minimum: `engines`, the build target, the CI matrix, the README badge and the major of `@types/node` move together, in one commit #maintenance 🔁 every year 📅 2027-04-30

## Decided against

These are cancelled and not deleted, so that nobody proposes them a second time. The
reasons are in [ARCHITECTURE.md](ARCHITECTURE.md) under "Non-goals".

- [-] Write to the vault: complete tasks, add tasks, edit them (for now: reconsidered given a compelling use case, and then opt-in) #engine ❌ 2026-09-12
- [-] Translate natural language into Tasks queries inside the server #mcp ❌ 2026-09-12
- [-] Port the engine to a compiled language, such as Go or Rust #engine ❌ 2026-09-12
- [-] Swap the runtime from Node to Bun. It runs there already and about 15% faster; requiring it would cost every user who has Node and not Bun #engine ❌ 2026-09-12

## Done

- [x] A result budget for `query_tasks`: an optional `limit` parameter, at most 100 tasks when neither the query nor the global query sets a limit, and an "N further tasks not shown" note whenever the server cut the result #mcp ⏫ ➕ 2026-09-12 ✅ 2026-12-22
- [x] Check whether the submodule pin is behind upstream, and whether the version named in the README still matches (moved to obsidian-tasks 8.6.0) #maintenance 🔁 every 3 months 📅 2026-12-12 ✅ 2026-10-25
- [x] Pin `rootDirs` to the `-root` directories on every transport, not only under `--http`, with `--allow-any-root` as the human opt-out #mcp #security ✅ 2026-09-12
- [x] Say problems in the vault's own terms: relative paths, line numbers instead of lines, `src/paths.ts` as the one place that decides #security #engine 🆔 relative-problems ✅ 2026-09-12
- [x] Lock that down with a test, where a path is built and not only where one is printed #tests #security ⛔ relative-problems ✅ 2026-09-12
- [x] Close the last two gaps in the walk test: a broken link, and a file that cannot be read once the walk has listed it #tests #engine ✅ 2026-09-12
- [x] Mark what came out of the vault as read data rather than as instructions, and escape a task line that spells the fence #mcp #security ✅ 2026-09-12
- [x] Bound what a request may cost to arrive: a body size limit, and socket timeouts for a client that dribbles #mcp #security ✅ 2026-09-12
- [x] An optional shared secret for `--http`, for a machine with more than one user on it #mcp #security ✅ 2026-09-12
- [x] Serve Streamable HTTP alongside stdio, on MCP SDK v2 #mcp ✅ 2026-09-12
- [x] `--summary`: run against a real vault without printing its contents #engine ✅ 2026-09-12
- [x] Restrict reading to a subpath with `-scope` #engine ✅ 2026-09-06
- [x] Compare `src/metadata.ts` against real Obsidian cache data #tests ✅ 2026-09-01

## Querying this file

Point the server at `docs/` and this file is the vault. From the repository
root:

```bash
node dist/cli.js docs examples/todo.txt
```

This is only a smoke test. It needs nothing of your own and shows in one command
that the build reads tasks at all, but it is a single short file that gets
shorter as items are ticked off. What the engine can do is measured against
`tests/fixture-vault/` and a real vault, see [TESTS.md](TESTS.md).

`examples/todo.txt` holds the query below. It shows what is open and not waiting
on something else, sorted by priority:

```tasks
not done
is not blocked
sort by priority
group by heading
```

Everything the format offers here is queryable in the same way: `priority is
above medium`, `tag includes #mcp`, `is blocked`, `due before tomorrow`,
`done after 2026-09-01`, `status.type is CANCELLED`. The full list of
instructions is what the `tasks_query_syntax` tool returns.
