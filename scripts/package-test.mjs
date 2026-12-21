/**
 * The npm package as a user gets it: packed, installed, started.
 *
 *   npm run test:package
 *
 * `npm test` proves the bundle in `dist/`; this proves what reaches people
 * through `npx`. It packs `package/` (see scripts/package.mjs) the way
 * `npm publish` would, checks what is in the tarball and its manifest,
 * installs it into a throwaway folder, runs the command through `npm exec` —
 * the machinery behind `npx` — and runs the MCP smoke test against the
 * installed copy. Nothing goes over the network: the package has no
 * dependencies and the tarball is a local file.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

/** Exactly these files, and no others, are published. */
const expectedFiles = [
    'LICENSE',
    'README.md',
    'THIRD_PARTY_NOTICES.md',
    'dist/server.js',
    'package.json',
    'skills/obsidian-tasks/SKILL.md',
];

let failures = 0;
function check(what, ok, detail = '') {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${what}${ok || !detail ? '' : `\n        ${detail}`}`);
    if (!ok) failures++;
}

/**
 * npm is `npm.cmd` on Windows, which Node only starts through a shell. The
 * arguments here are paths under the temp folder and fixed words, so the
 * shell has nothing to interpret.
 */
function npm(args, cwd) {
    const result = spawnSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
    if (result.error) throw result.error;
    return result;
}

const work = mkdtempSync(join(tmpdir(), 'obsidian-tasks-package-'));
try {
    console.log('The packed package');
    const packed = npm(['pack', resolve(root, 'package'), '--pack-destination', work, '--json'], root);
    if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stderr}`);
    const [info] = JSON.parse(packed.stdout);
    const tarball = join(work, info.filename);

    const files = info.files.map((file) => file.path).sort();
    check('it holds exactly the expected files', JSON.stringify(files) === JSON.stringify(expectedFiles), files.join(', '));
    check(`it is ${source.name}@${source.version}`, info.name === source.name && info.version === source.version);
    // A generous bound: the bundle is ~3.5 MB. Growing past this means
    // something was swept in that should not have been.
    check('it stays under 8 MB unpacked', info.unpackedSize < 8_000_000, `${info.unpackedSize} bytes`);

    console.log('\nIts manifest');
    const installDir = join(work, 'install');
    const installed = npm(['install', '--prefix', installDir, '--no-audit', '--no-fund', tarball], work);
    check('it installs', installed.status === 0, installed.stderr);
    const packageDir = join(installDir, 'node_modules', source.name);
    const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
    // The bundle carries everything; a declared dependency would only make
    // npx download packages that are never loaded.
    check(
        'it declares no dependencies',
        !manifest.dependencies && !manifest.optionalDependencies && !manifest.peerDependencies,
    );
    check('its command is the server', manifest.bin?.[source.name] === 'dist/server.js', JSON.stringify(manifest.bin));
    check('it is not marked private', manifest.private === undefined);
    check(
        'it carries the MCP Registry name',
        manifest.mcpName === source.mcpName && manifest.mcpName.startsWith('io.github.'),
        manifest.mcpName,
    );
    check(
        'its repository is this one (provenance requires the match)',
        manifest.repository?.url === 'git+https://github.com/Cito/obsidian-tasks-engine-mcp.git',
        manifest.repository?.url,
    );

    console.log('\nStarted as npx starts it');
    const engine = JSON.parse(readFileSync(resolve(root, 'vendor/obsidian-tasks/package.json'), 'utf8')).version;
    const shown = npm(['exec', '--yes', `--package=${tarball}`, '--', source.name, '--version'], work);
    check(
        'the command answers --version',
        shown.status === 0 && shown.stdout.trim() === `${source.name} ${source.version} (Obsidian Tasks ${engine})`,
        `exit ${shown.status}: ${shown.stdout}${shown.stderr}`,
    );

    console.log('\nThe MCP layer, from the installed copy');
    const smoke = spawnSync(
        process.execPath,
        [resolve(root, 'scripts/mcp-smoke.mjs'), '--server', join(packageDir, 'dist', 'server.js')],
        { encoding: 'utf8' },
    );
    const summary = smoke.stdout.trim().split('\n').pop();
    check(`the smoke test passes (${summary})`, smoke.status === 0, smoke.stdout.split('\n').filter((l) => l.includes('FAIL')).join('\n'));
} finally {
    rmSync(work, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nThe package is as it should be.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
