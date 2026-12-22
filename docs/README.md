# Documentation

The [project README](../README.md) is the place to start. These pages have the
details.

## For users

| | |
|---|---|
| [SETUP.md](SETUP.md) | Set the server up in each app, on Windows and with Node version managers. Updates, the skill, and building from source. |
| [USAGE.md](USAGE.md) | The three tools and their response, HTTP, limiting what can be read, the command-line tool, and checking your own vault. |

## For contributors

| | |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Why the project is built this way, how it protects a private vault, and what this server will never do. |
| [TESTS.md](TESTS.md) | The four layers of checks, and what each one can and cannot do. |
| [TODO.md](TODO.md) | What is still open, and the recurring checks. It uses the Obsidian Tasks format, so it is also an example of what the server reads. |

The rules for patches are in [CONTRIBUTING.md](../CONTRIBUTING.md).

There is also a **detailed map of the engine**: which vendor class does what,
which runtime symbols the shim has to provide and in which order the plugin
starts up. It is a skill for Claude Code, but also an ordinary Markdown file
that you can read without it:
`.claude/skills/obsidian-tasks-engine/SKILL.md`.
