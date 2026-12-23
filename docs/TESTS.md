# Checks

```bash
npm test                              # everything: static checks, self-check, invariants, comparison
npm run typecheck                     # only the types, src/ and tests/
npm run lint                          # only the lint rules
npm run conformance                   # only the comparison with Obsidian
npm run check -- /path/to/vault       # only the invariants, against a real vault
node scripts/mcp-smoke.mjs [vault]           # the MCP layer over real stdio
node scripts/mcp-smoke.mjs --http [vault]    # the same over Streamable HTTP
node scripts/mcp-smoke.mjs --era modern      # only one of the two protocol eras
npm run test:package                         # the npm package: pack, install, start
```

All of this passes after a fresh clone; you do not need a vault of your own.

There are four layers, and each one catches something different:

| | checks against | needs an expected result? |
|---|---|---|
| static checks | the code, without running it | no, and no vault either |
| self-check | invented fixtures | yes, written by hand |
| comparison | real Obsidian data | yes, but produced by **Obsidian** |
| invariants | rules that hold for every vault | **no**, they run on any vault |

The static layer is the cheapest and covers the least: `tsc --noEmit` plus
ESLint, over `src/`, `tests/` and `scripts/` only. It can tell that a value is
not what the code thinks it is, or that a promise is never awaited. It cannot
tell whether a query returns what Obsidian returns. Why it stops at the vendor
tree, and why certain lint rules are there, is in
[CONTRIBUTING.md](../CONTRIBUTING.md) under "The static checks".

The self-check also runs one smoke test on `docs/` itself. [TODO.md](TODO.md) is
written in the Tasks format, so the folder is a small vault, and reading it
shows that the build can read tasks out of ordinary notes at all. The test
asserts nothing about the contents, because the file is short and gets shorter
as items are ticked off. It does not replace the fixtures or a run against a
real vault.

## Why there is no test suite of our own for the query language

The submodule comes with more than 700 test files. They check the 40 filter
classes, the boolean parser, and the date and recurrence logic, which is the
part this project does **not** touch. Repeating those tests here would be the
same mistake as reimplementing the engine.

So we only check what this project adds:

| File | checks |
|---|---|
| `tests/selftest.ts` | settings, tree, tabs, CRLF, block quotes and callouts, numbered parents, nesting, special characters, writing systems, dependencies, headings, frontmatter, code blocks (also inside list items and callouts, and indented ones), formulas, the note and heading shown behind a task, a query that asks about its own note, all against `tests/fixture-vault`, plus the limits added to a query (same result as with that `limit` line), the note on date filters the engine reads differently from how they are written (and none on any date filter in the engine's documentation), plus the global filter and vault switching against `tests/fixture-vault-filter`, plus the directory walk (links out of the vault, links that loop, a broken link, an unreadable directory, an unreadable file, a Windows junction, a `-scope` that is a link out of the vault, accents and spaces in paths, a decomposed accent in a file or folder name, which is read, reported in composed form and found by a query typed the usual way, as in Obsidian; iCloud placeholders; and, where the file system ignores case, as on macOS and Windows, the vault path in another letter case) and how a problem is worded (no absolute path, no quoted source line, a vault path that does not exist is named as the problem) against throwaway vaults built on the spot, because neither symlinks nor permissions survive a fixture in git; the third-party notices the build writes. CI runs it on Linux, macOS and Windows |
| `src/invariants.ts` | properties that must hold for **every** vault; from `selftest.ts` over the fixtures, via `--check` over any other vault |
| `tests/conformance.ts` | `src/metadata.ts` and the shim against real Obsidian data |
| `scripts/mcp-smoke.mjs` | the MCP layer against a real server: tool list, call, error case, the `<vault-content>` fence around what was read, the default limit on a large vault and the note announcing it, the note on a misread date filter, the skill served over MCP (listed once, verified by size and digest, byte for byte `SKILL.md` even from a lone copy of the server, the only resource and template there are, and other skill, `..` and `file://` addresses refused), over both transports (stdio, Streamable HTTP) and in both protocol eras (the 2025 `initialize` handshake and 2026-07-28), four combinations in all; over stdio the `rootDirs` boundary and its `--allow-any-root` opt-out, over HTTP the same boundary plus refused methods, the Origin check, the body-size and `Content-Length` limits and the optional shared secret; how the server starts: `--version`, `--help`, and the refusal of an unknown option, a missing `-root` value or a `-root` that does not exist |
| `examples/*.txt` | run by `selftest.ts`: every example query still parses and runs, so an instruction renamed in the submodule surfaces here |
| `scripts/package-test.mjs` | the npm package as a user gets it: exactly the expected files in the tarball, a manifest without dependencies and with the right command, MCP Registry name and repository; installed, started through `npm exec` (what `npx` runs), the release workflow's `npm stage publish` command as a dry run, and the MCP smoke test against the installed copy. CI runs it on Linux, macOS and Windows |
| CI, Node 20 | the bundle on a Node older than `engines`: exits 1 with a message naming the minimum, before anything in it can fail with a less clear message |
| `skills/*/SKILL.md` | run by `selftest.ts`: every ```` ```tasks ```` block in a skill parses and runs with JavaScript off, as on the MCP server, because a skill must not teach a query the engine refuses |

## The comparison with Obsidian

This is the most important check. Under
`vendor/obsidian-tasks/tests/Obsidian/__test_data__/` are 93 JSON files (that
count is upstream's and grows with the submodule), each
holding the content of a note **and** the `CachedMetadata` Obsidian itself
produced for it, plus Obsidian's results for `getAllTags()` and
`parseFrontMatterTags()`.

So we can check `src/metadata.ts` against what Obsidian really does and do not
have to guess. We compare what `FileParser` actually evaluates: which lines are
list items, which character is in the checkbox, who is whose parent, and the
headings. Columns and byte offsets are not compared, because nothing uses them.

**Status: all 93 files match at the time of writing.**

The comparison showed us several rules that nobody would guess:

- A list item is a child of the previous one if its indentation reaches at
  least that item's **content column** (CommonMark). Being larger than that
  item's own indentation is not enough: ` - [ ] x` after `- [ ] y` is a sibling
  and not a child.
- `tags: one, two` in the frontmatter yields **no tags at all**: Obsidian does
  not split the string, and a tag containing a comma and a space is invalid. An
  empty list yields `[]`, an empty field `null`.
- List items in `%% … %%` and `<!-- … -->` do not count. For **tags**, though,
  Obsidian differs: those in `%% … %%` end up in the cache, those in
  `<!-- … -->` do not.
- If the text after the checkbox itself starts with a list marker
  (`- [ ] 1. Text`), a second, embedded list item appears on the same line
  (Obsidian issue 3481).
- Without a checkbox in front, it is the other way round: `* * [ ] Text` or
  `1. 1. [ ] Text` opens a list on the item's own line, and Obsidian records that
  list as a root and not as a child, including the siblings on the following
  lines (Obsidian issue 4081). The plugin then misses the inner task, in Obsidian
  as well as here; upstream's `FileParser.test.ts` expects exactly that.

## The invariants

The self-check and the comparison need an **expected result** that somebody
wrote down. Nobody does that for a vault with a few thousand files, so for a
long time all we could do there was look at the output. That is how the tab bug
was found: no test caught it, but some output looked odd.

An invariant needs no expected result. It is a statement that is always true,
whatever the files contain:

| Rule | Statement |
|---|---|
| LineNumber | The line number of a list item points at the line it came from. |
| Indentation | Two consecutive list items with character-identical indentation, with nothing less deeply indented between them, are siblings. |
| Tree | Parents come before their children, in the same file, without cycles, linked both ways. |
| Heading | The preceding heading is the nearest heading above the line. |
| Tags | Every tag of a task also appears in the Markdown of its line. |
| RoundTrip | The line written back contains the same characters as the original line. |

So the same check runs over the fixtures **and** over any large, unknown vault,
including one whose contents nobody may show to anybody else. That is the usual
case for real vaults.

### Why "Indentation" would have found the tab bug

The bug measured indentation in columns (tab = 4) but the parent's content
column in characters, so tab-indented siblings turned into a staircase. The rule
says that two items with **character-identical** indentation are siblings. It
knows nothing about tabs and does not need to know how wide one counts, which
was exactly the question behind the bug.

You can reproduce this: put the old bug back into `src/metadata.ts`, and
`npm run check -- tests/fixture-vault` reports
`Tabs.md:5 — indented identically to line 4 ("\t"), but a different parent`.
A fixture only catches what somebody thought of. The invariant also catches
other cases.

### The limit

Invariants do not prove that the result is *right*, only that it is consistent
with itself. An engine that swallows every task violates none of them. So they
do not replace the other layers. They add to them, because no other layer works
on input that nobody has read in advance.

### What they have already found

The rule "RoundTrip" was at first "produces the same line again" and reported
nine hits against a real vault. All were harmless: `toFileLineString()`
normalises on purpose (double spaces disappear, the emoji fields come out in the
plugin's order). So we narrowed the rule to what must always hold: **the same
characters**. A swallowed date changes which characters are there, reordering
does not.

## What a real vault showed in addition

The Obsidian comparison files do not cover everything. Two gaps are known and
are now closed by fixtures of our own:

- **Tabs** do not appear in the comparison files (`Tabs.md`).
- **CRLF line endings** do not either. A vault from Windows yielded **zero**
  tasks because of that: the line analysis recognised neither headings nor list
  items and did not report it. Since then, `src/vault.ts` normalises while
  reading (`Line-Endings.md`).

So this still applies: **after every change to `src/`, also run against a real,
large vault**, now with `npm run check -- /path/to/vault`.

### Keeping that output to yourself

The check reads somebody's private notes, and a finding quotes the line it
found and names the note. With `--summary`, the same run prints only counts, rule
names and timings, without task text, note names or quoted lines. Use it for
output that goes into an issue, a CI log or a terminal somebody else reads:

```bash
node dist/cli.js --check --summary /path/to/vault
node dist/cli.js --summary /path/to/vault examples/morning-briefing.txt
```

This is tested: the *Discretion* section of `tests/selftest.ts` runs the real CLI
both ways and fails if a task line or a note name survives `--summary`.

## Writing systems

`tests/fixture-vault/Languages/` holds one file per script. Each uses its
characters in three places: in the **file name**, in the **task text** and in a
**tag**. These take different paths through the code. File names go through the
directory walk and `path includes`, task text goes through description and round
trip, and tags go through the tag regex in `src/metadata.ts`.

The scripts were picked because each one stresses something different:

| File | What it stresses |
|---|---|
| `Deutsch.md` | umlauts and eszett |
| `Français.md` | accents and cedillas |
| `Português.md` | til, cedilla, circumflex and crase on top of each other |
| `Українська.md` | Cyrillic |
| `日本語.md` | kanji, hiragana, katakana; no letter case |
| `中文.md` | Han characters, full-width punctuation |
| `한국어.md` | Hangul syllables |
| `Türkçe.md` | dotless `ı` and dotted `İ`, the classic case-folding trap, and `includes` matches case-insensitively |
| `فارسی.md` | right-to-left, plus a zero-width non-joiner **inside** a word |
| `עברית.md` | right-to-left, plus combining niqqud on the letters |
| `ภาษาไทย.md` | written without spaces between words, with marks stacked above and below |

`tests/selftest.ts` has a *Writing systems* section that checks, per file,
that it is found under its own name, that the task text survives intact and
that a tag in that script matches. Across all of them, it checks that
`description includes` works with a non-Latin search text (including the dotless
`ı`, accented capitals folded to lower case, right-to-left text and a Thai word
not delimited by spaces), that the tree still nests, and that every language file
contributes its five open and one done task. The invariants run over these files
as well, so line numbers, tree and round trip are covered for them too.

These fixtures are there to show that everything works per code point and not
per byte. They are also the one place in this repo where text is deliberately
not English.

Deliberately not covered: Greek final sigma (`ς`/`σ`), Devanagari, and
Unicode normalisation. A file name in NFD, as macOS writes it, would be a
worthwhile test, but it behaves differently depending on the file system, so it
does not belong in a fixture that has to pass everywhere.

## Running the submodule's tests directly

Not set up so far. It would need the plugin's development dependencies
(`yarn install` in `vendor/obsidian-tasks`, with Jest, ts-jest and Svelte) and
a Jest configuration of its own aliasing `obsidian` to our shim. The benefit
would be small: those tests check the engine, and we do not change it. The
valuable part is their **data**, and `tests/conformance.ts` already uses that
without any extra dependency.
