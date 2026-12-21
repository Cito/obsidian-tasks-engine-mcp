import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { writeNotices } from './notices.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The version the MCP server reports. Baked in here rather than read at run
// time: dist/ is a bundle and has no package.json beside it.
const { version, engines } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

// And the engine's, for `--version`: a bug report should name both.
const engineVersion = JSON.parse(readFileSync(resolve(root, 'vendor/obsidian-tasks/package.json'), 'utf8')).version;

// The oldest Node the bundle is meant for, from `engines` — the one place it
// is written down. `npx` only warns when Node is older than that, and the
// bundle would then fail somewhere inside the MCP SDK with a message that
// names neither Node nor a version. The banner below says it first.
// CI runs the bundle on an older Node to see the message come out.
const minimum = /^>=\s*(\d+)\.(\d+)/.exec(engines.node)?.slice(1).map(Number);
if (!minimum) throw new Error(`build: cannot read a minimum from engines.node "${engines.node}"`);

// Plain old syntax on purpose: this has to run on a Node that may not
// understand the rest of the file's features.
const nodeCheck = `{
    var __have = process.versions.node.split('.').map(Number);
    if (__have[0] < ${minimum[0]} || (__have[0] === ${minimum[0]} && __have[1] < ${minimum[1]})) {
        process.stderr.write('obsidian-tasks-engine-mcp needs Node.js ${minimum.join('.')} or newer, but this is Node.js ' +
            process.versions.node + '. Install a current Node.js from https://nodejs.org and try again.\\n');
        process.exit(1);
    }
}`;

// The trick the whole project rests on: 'obsidian' is aliased to our shim.
// That makes it possible to bundle the real query engine outside Obsidian.
const result = await build({
    // Set the output names explicitly: as soon as entry points come from
    // several directories, esbuild would otherwise produce dist/src/… and
    // dist/tests/… — and the MCP configuration points at dist/server.js.
    entryPoints: [
        { in: resolve(root, 'src/cli.ts'), out: 'cli' },
        { in: resolve(root, 'src/server.ts'), out: 'server' },
        { in: resolve(root, 'tests/selftest.ts'), out: 'selftest' },
        { in: resolve(root, 'tests/conformance.ts'), out: 'conformance' },
    ],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outdir: resolve(root, 'dist'),
    alias: { obsidian: resolve(root, 'src/obsidian-shim.ts') },
    define: { __VERSION__: JSON.stringify(version), __ENGINE_VERSION__: JSON.stringify(engineVersion) },
    // The query language quick reference goes into the bundle as text, so
    // that dist/server.js does not need the repo path to the submodule.
    loader: { '.md': 'text' },
    // A few dependencies (yaml, for instance) ship as CommonJS and call
    // `require('process')`. An ESM bundle has no require — supply one here,
    // otherwise startup fails. The Node check goes first.
    banner: {
        js: `${nodeCheck}\nimport { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);`,
    },
    // Which files went into which bundle — the source for the notices below.
    metafile: true,
    logLevel: 'info',
});

// The two bundles that are shipped; the test bundles never leave the repo.
const count = writeNotices(root, result.metafile, ['dist/server.js', 'dist/cli.js'], resolve(root, 'dist/THIRD_PARTY_NOTICES.md'));
console.log(`  dist/THIRD_PARTY_NOTICES.md  ${count} third-party packages`);
