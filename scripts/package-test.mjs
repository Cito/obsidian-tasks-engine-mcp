/**
 * The npm package as a user gets it: packed, installed, started.
 *
 *   npm run test:package
 *   npm run test:package -- --keep DIR   # and leave the tested tarball in DIR
 *
 * `npm test` proves the bundle in `dist/`; this proves what reaches people
 * through `npx`. It packs `package/` (see scripts/package.mjs) the way
 * `npm publish` would, checks what is in the tarball and its manifest,
 * installs it into a throwaway folder, runs the command through `npm exec` —
 * the machinery behind `npx` — and runs the MCP smoke test against the
 * installed copy. Nothing goes over the network: the package has no
 * dependencies and the tarball is a local file. npm's cache for all of it
 * lives in the throwaway folder too, so a run leaves nothing behind.
 *
 * `--keep` is for the release workflow: it publishes exactly the tarball
 * that passed here, not one packed again afterwards.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const keepIndex = process.argv.indexOf('--keep');
const keep = keepIndex >= 0 ? process.argv[keepIndex + 1] : undefined;
if (keepIndex >= 0 && !keep) {
    console.error('--keep needs a directory.');
    process.exit(2);
}

/**
 * The npm that runs this script, started directly with Node. Spawning `npm`
 * by name would need a shell on Windows (it is `npm.cmd` there), and a shell
 * splits a path with a space in it — a repository under `C:\Users\Jane Doe`.
 */
const npmCli = process.env.npm_execpath;
if (!npmCli) {
    console.error('Run this as `npm run test:package`: it uses the npm that runs it (npm_execpath).');
    process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'obsidian-tasks-package-'));
const cache = join(work, 'npm-cache');

function npm(args, cwd) {
    const result = spawnSync(process.execPath, [npmCli, '--cache', cache, ...args], { cwd, encoding: 'utf8' });
    if (result.error) throw result.error;
    return result;
}

try {
    console.log('The packed package');
    const packed = npm(['pack', resolve(root, 'package'), '--pack-destination', work, '--json'], root);
    if (packed.status !== 0) throw new Error(`npm pack failed:\n${packed.stderr}`);
    // A list up to npm 11, an object keyed by package name from npm 12 on.
    const [info] = Object.values(JSON.parse(packed.stdout));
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

    // And as a person types it: `npx`, with the tarball named relative to
    // the current folder. npm 11 on Windows was seen to fail this with exit
    // code 128 and no message while `npm exec` with a full path passed.
    const npxCli = join(dirname(npmCli), 'npx-cli.js');
    const typed = spawnSync(
        process.execPath,
        [npxCli, '--cache', cache, '-y', `--package=./${info.filename}`, source.name, '--version'],
        { cwd: work, encoding: 'utf8' },
    );
    check(
        'npx with the package file answers --version',
        typed.status === 0 && typed.stdout.includes(`${source.name} ${source.version}`),
        `exit ${typed.status}: ${typed.stdout}${typed.stderr}`,
    );

    // The release workflow's own command, rehearsed. `npm stage publish`, like
    // `npm publish`, reads a path without `./` as a GitHub shorthand
    // (`release/x.tgz` became `github.com/release/x.tgz.git`), which is how
    // the first v0.2.0 run failed. Same folder name, same spelling, same flags
    // as the `Stage for approval` step in .github/workflows/release.yml, minus
    // `--provenance`, which needs the workflow's OIDC token. A dry run uploads
    // nothing and needs no login; the empty user config keeps a developer's
    // own token out.
    console.log('\nStaged as the release workflow stages it');
    const releaseDir = join(work, 'release');
    mkdirSync(releaseDir);
    copyFileSync(tarball, join(releaseDir, info.filename));
    const emptyConfig = join(work, 'empty-npmrc');
    writeFileSync(emptyConfig, '');
    // npm 10, which Node 22 brings, has no `stage`. The release job runs
    // Node 24's npm and checks for `stage` itself, so here an npm without it
    // is said, not failed: the rehearsal runs on every CI job with npm 11.
    const canStage = npm(['stage', 'publish', '--help'], work).status === 0;
    if (!canStage) {
        const version = npm(['--version'], work).stdout.trim();
        console.log(`  skip  npm ${version} cannot stage; the release job's npm is rehearsed on Node 24 and 26`);
    }
    const rehearsal = !canStage ? null : npm(
        ['stage', 'publish', `./release/${info.filename}`, '--access', 'public', '--dry-run', '--userconfig', emptyConfig],
        work,
    );
    // What is rehearsed is the reading of the path: npm has to open it as a
    // tarball and name what is in it. Whether that version may still be
    // published is a separate question, and once it has been released, npm 11
    // answers no even to a dry run — so between a release and the next version
    // bump that refusal is the expected answer, not a failure. A git error, or
    // anything else, is.
    if (rehearsal) {
        const said = `${rehearsal.stdout}${rehearsal.stderr}`;
        const readAsTarball = said.includes(`name: ${source.name}`) && said.includes(`version: ${source.version}`);
        const alreadyPublished = said.includes(`You cannot publish over the previously published versions: ${source.version}.`);
        check(
            'npm stage publish takes the tarball as the workflow names it',
            readAsTarball && (rehearsal.status === 0 || alreadyPublished),
            `exit ${rehearsal.status}: ${rehearsal.stderr.trim().split('\n').slice(-5).join('\n')}`,
        );
    }

    console.log('\nThe MCP layer, from the installed copy');
    const smoke = spawnSync(
        process.execPath,
        [resolve(root, 'scripts/mcp-smoke.mjs'), '--server', join(packageDir, 'dist', 'server.js')],
        { encoding: 'utf8' },
    );
    const summary = smoke.stdout.trim().split('\n').pop();
    // A crash fails no check and prints no FAIL line; its cause is on stderr.
    const why = [
        ...smoke.stdout.split('\n').filter((line) => line.includes('FAIL')),
        ...smoke.stderr.trim().split('\n').slice(-15),
    ].join('\n');
    check(`the smoke test passes (${summary})`, smoke.status === 0, why);

    if (keep && failures === 0) {
        mkdirSync(keep, { recursive: true });
        copyFileSync(tarball, join(keep, info.filename));
        console.log(`\nKept ${join(keep, info.filename)}`);
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nThe package is as it should be.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
