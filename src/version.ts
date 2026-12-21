/**
 * What this build is, for `--version` and for the MCP handshake.
 *
 * Both values are baked in by `scripts/build.mjs`: the bundle has no
 * package.json beside it to read them from at run time.
 */

/** Replaced by esbuild with the version from `package.json`. */
declare const __VERSION__: string;

/** Replaced by esbuild with the version of the obsidian-tasks submodule. */
declare const __ENGINE_VERSION__: string;

export const version = __VERSION__;

/** One line naming both, since a bug report needs both. */
export const versionLine = `obsidian-tasks-engine-mcp ${__VERSION__} (Obsidian Tasks ${__ENGINE_VERSION__})`;
