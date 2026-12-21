/**
 * Assembles the npm package in `package/` from a finished build.
 *
 *   npm run package        # build, then this
 *   npm pack ./package     # what would be published, as a tarball
 *
 * Why a folder of its own rather than publishing the repository root: the
 * bundle already contains the engine and every runtime dependency, so the
 * published package must declare **no** dependencies — otherwise `npx` would
 * download twenty-odd packages that are never loaded. In the repository they
 * stay in `dependencies`, where the audit, Dependabot and the build need them.
 * The manifest written here is the published one; the repository's
 * package.json keeps `"private": true`, so a stray `npm publish` from the root
 * is refused.
 *
 * What goes in is listed below, file by file, and nothing else: the server
 * bundle, the third-party notices it needs, the licence, the README and the
 * skill. No source, no tests, no vendor tree.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = resolve(root, 'package');

/** Source (relative to the repository) → place in the package. */
const contents = [
    ['dist/server.js', 'dist/server.js'],
    ['dist/THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
    ['LICENSE', 'LICENSE'],
    ['README.md', 'README.md'],
    ['skills/obsidian-tasks/SKILL.md', 'skills/obsidian-tasks/SKILL.md'],
];

/** Copied from the repository's manifest as they are. */
const kept = [
    'name',
    'version',
    'description',
    'license',
    'author',
    'homepage',
    'repository',
    'bugs',
    'keywords',
    'type',
    'engines',
    'mcpName',
];

const source = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const manifest = {};
for (const key of kept) {
    if (source[key] === undefined) throw new Error(`package: package.json has no "${key}"`);
    manifest[key] = source[key];
}
// The command users type, and the one an MCP configuration names.
manifest.bin = { [source.name]: 'dist/server.js' };

for (const [from] of contents) {
    if (!existsSync(resolve(root, from))) {
        throw new Error(`package: ${from} is missing — run \`npm run build\` first`);
    }
}

rmSync(target, { recursive: true, force: true });
for (const [from, to] of contents) {
    mkdirSync(dirname(resolve(target, to)), { recursive: true });
    cpSync(resolve(root, from), resolve(target, to));
    // npm packs the modes it finds. A checkout made under a strict umask has
    // owner-only files, and the package would hand those on; set what every
    // published file should have. (No effect on Windows, which has no modes.)
    // The command itself executable, as a bin is by convention; npm sets that
    // on install anyway, other installers may not.
    chmodSync(resolve(target, to), to === manifest.bin[source.name] ? 0o755 : 0o644);
}
writeFileSync(resolve(target, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
chmodSync(resolve(target, 'package.json'), 0o644);

console.log(`package/  ${manifest.name}@${manifest.version}, ${contents.length + 1} files`);
