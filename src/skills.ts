/**
 * The skill for the assistant, served over MCP ("Skills over MCP",
 * `io.modelcontextprotocol/skills`).
 *
 * `skills/obsidian-tasks/SKILL.md` tells an assistant to answer task questions
 * with `query_tasks` instead of reading notes, and how to write the queries.
 * Installed separately, it can be a different version from the server it
 * describes; served by the server, it is always the one that matches. A client
 * that supports the extension lists it under `skill://obsidian-tasks/SKILL.md`
 * and loads it when the skill is needed; every other client ignores it.
 *
 * The text is bundled at build time, like the quick reference — **nothing here
 * reaches the file system at run time.** That is why the catalog is built from
 * `memorySkillFiles` and not from a directory: no new path is read, and what
 * is served is byte for byte the repository's file, which
 * `scripts/mcp-smoke.mjs` checks over the wire — also from a lone copy of the
 * server in an empty folder, where no `SKILL.md` could be read from disk. The content is ours, the same for every user and every
 * vault, so it may be cached publicly.
 *
 * Built once at start-up and handed to `createServer` through `ServerConfig`:
 * over HTTP a server is built per request, and one catalog serves them all.
 */
import { memorySkillFiles, SkillsExtension, type SkillCatalog } from '@modelcontextprotocol/server/ext/skills';

import skillMarkdown from '../skills/obsidian-tasks/SKILL.md';

/** The skill's text, as it is served. */
export const skillText = skillMarkdown;

/**
 * Build the catalog. `strict`: a skill the SDK finds fault with stops the
 * server at start-up rather than being left out of the list without a word.
 */
export function loadSkills(): Promise<SkillCatalog> {
    return SkillsExtension.load(memorySkillFiles({ 'obsidian-tasks/SKILL.md': skillText }), {
        strict: true,
        cacheHint: { ttlMs: 60 * 60 * 1000, cacheScope: 'public' },
    });
}
