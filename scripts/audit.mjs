/**
 * `npm audit` over the runtime dependencies, minus advisories that have been
 * looked at and found not to apply.
 *
 * Most runtime dependencies are the engine's, at the versions it declares,
 * and they move with the submodule rather than on their own. An advisory in
 * one of them can therefore stay open for weeks after it has been assessed —
 * and a check that is red for weeks is a check nobody reads, so the next,
 * real advisory would go unseen. Hence `.github/audit-allowlist.json`: each
 * entry names one advisory in one package, says why it does not reach this
 * server, and carries a date by which it has to be looked at again.
 *
 * The check fails on
 *
 *   - an advisory that is not on the list,
 *   - an entry whose `recheck` date has passed, or lies more than 92 days
 *     ahead (an acceptance is a reprieve, not a waiver),
 *   - an entry that no longer matches anything — the bump that fixed it
 *     should also remove it, or the list stops saying what is true.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const allowlistPath = '.github/audit-allowlist.json';
const maxDaysAhead = 92;

const npm = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    cwd: root,
    encoding: 'utf8',
    shell: false,
});

if (npm.error) {
    process.stderr.write(`Could not run npm audit: ${npm.error.message}\n`);
    process.exit(2);
}

// npm audit exits non-zero whenever it finds anything, so its status says
// nothing here; the report does.
let report;
try {
    report = JSON.parse(npm.stdout);
} catch {
    process.stderr.write(`npm audit did not return a report:\n${npm.stdout}${npm.stderr}\n`);
    process.exit(2);
}
if (report.error) {
    process.stderr.write(`npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}\n`);
    process.exit(2);
}

// Each advisory appears as an object in `via` of the package it is in; a
// string in `via` only points at another package and is covered there.
const advisories = new Map();
for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via) {
        if (typeof via !== 'object') continue;
        const id = via.url?.split('/').pop() ?? String(via.source);
        advisories.set(`${id} ${via.name}`, { id, package: via.name, severity: via.severity, title: via.title });
    }
}

const allowlist = JSON.parse(readFileSync(resolve(root, allowlistPath), 'utf8'));
const today = new Date().toISOString().slice(0, 10);
const latest = new Date(Date.now() + maxDaysAhead * 86_400_000).toISOString().slice(0, 10);
const failures = [];
const accepted = [];

for (const entry of allowlist) {
    const where = `${allowlistPath}: ${entry.id} in ${entry.package}`;
    if (!/^GHSA-[\w-]+$/.test(entry.id ?? '') || !entry.package || !entry.reason?.trim()) {
        failures.push(`${where}: needs an id (GHSA-…), a package and a reason`);
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.recheck ?? '')) {
        failures.push(`${where}: needs a recheck date, YYYY-MM-DD`);
    } else if (entry.recheck < today) {
        failures.push(`${where}: recheck date ${entry.recheck} has passed — look at it again`);
    } else if (entry.recheck > latest) {
        failures.push(`${where}: recheck date ${entry.recheck} is more than ${maxDaysAhead} days ahead`);
    } else if (!advisories.has(`${entry.id} ${entry.package}`)) {
        failures.push(`${where}: no longer reported — remove the entry`);
    }
}

for (const [key, advisory] of advisories) {
    const entry = allowlist.find((candidate) => `${candidate.id} ${candidate.package}` === key);
    const line = `${advisory.id} in ${advisory.package} (${advisory.severity}): ${advisory.title}`;
    if (!entry) failures.push(`not assessed: ${line}`);
    else if (entry.recheck >= today && entry.recheck <= latest) accepted.push(`${line} — recheck by ${entry.recheck}`);
}

for (const line of accepted) process.stdout.write(`  accepted  ${line}\n`);
for (const line of failures) process.stdout.write(`  FAILED    ${line}\n`);

const total = advisories.size;
process.stdout.write(
    `\n${total} advisor${total === 1 ? 'y' : 'ies'} in runtime dependencies, ` +
        `${accepted.length} accepted, ${failures.length} problem${failures.length === 1 ? '' : 's'}.\n`,
);
process.exit(failures.length === 0 ? 0 : 1);
