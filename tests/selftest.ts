/**
 * Self-check against tests/fixture-vault.
 *
 *   npm test
 *
 * Only what **this** project contributes is checked: the cache built from
 * Markdown (`src/metadata.ts`), adopting the vault settings (`src/settings.ts`)
 * and the path through `src/engine.ts`. The query language itself belongs to
 * the submodule and is tested there — see `docs/TESTS.md`.
 */
import '../src/bootstrap';

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { dateNotes } from '../src/date-notes';
import { explainOnly, runQuery, withoutSortKey, type QueryOutcome } from '../src/engine';
import { checkVault, RULES } from '../src/invariants';
import { report } from '../src/mcp';
import { isInside, vaultRelative } from '../src/paths';
import { fieldCreators } from '../vendor/obsidian-tasks/src/Query/FilterParser';
import { Query } from '../vendor/obsidian-tasks/src/Query/Query';

// The build output lives in dist/, so go one level up from the bundle.
const vault = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixture-vault');
const vaultWithFilter = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixture-vault-filter');
const examplesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'examples');

let failures = 0;

function check(label: string, condition: boolean, detail = '') {
    if (condition) {
        console.log(`  ok      ${label}`);
    } else {
        failures++;
        console.log(`  FAILED  ${label}${detail ? '\n          ' + detail.split('\n').join('\n          ') : ''}`);
    }
}

async function ask(filters: string): Promise<QueryOutcome> {
    const outcome = await runQuery([vault], filters, { enableJs: true });
    if (outcome.error) throw new Error(`Query not understood:\n${filters}\n${outcome.error}`);
    return outcome;
}

const descriptions = (outcome: QueryOutcome) => outcome.tasks.map((task) => task.description);

console.log('\nSettings taken from the vault');
{
    const outcome = await ask('not done');
    check("the vault's data.json was found", outcome.settings.settingsFile !== null);
    check(
        'the custom status [-] is registered',
        outcome.settings.statusSymbols.includes('[-]'),
        outcome.settings.statusSymbols.join(' '),
    );
    check(
        '[-] counts as cancelled, not as open',
        !descriptions(outcome).includes('Cancelled task'),
        descriptions(outcome).join(' | '),
    );
}

console.log('\nCode blocks and frontmatter are not task sources');
{
    const outcome = await ask('description includes code block');
    check('nothing out of ``` blocks', outcome.matched === 0, descriptions(outcome).join(' | '));

    const tildes = await ask('description includes tilde block');
    check('nothing out of ~~~ blocks', tildes.matched === 0, descriptions(tildes).join(' | '));

    const real = await ask('description includes Real task');
    check('the real task next to them is found', real.matched === 1);

    const examples = await ask('description includes example line');
    check('nothing out of nested blocks, indented code or formulas', examples.matched === 0, descriptions(examples).join(' | '));
    const around = await ask('description includes around a block\nshow tree\nhide backlink');
    check(
        'the tasks around such blocks are found, with their tree',
        around.markdown.trim() ===
            [
                '- [ ] Parent around a block',
                '    - [ ] Child around a block',
                '- [ ] Numbered around a block',
                '- [ ] After an unclosed one, around a block',
                '- [ ] Callout around a block',
                '    - [ ] Callout child around a block',
                '- [ ] Below inline code, around a block',
                '- [ ] Below indented code, around a block',
                '- [ ] Below a formula, around a block',
                '- [ ] Below a formula on one line, around a block',
                '- [ ] Below an unclosed formula, around a block',
            ].join('\n'),
        around.markdown,
    );
}

console.log('\nWhere a task is');
{
    const last = (outcome: QueryOutcome) => outcome.markdown.trim().split('\n').at(-1) ?? '';
    const shown = await ask('description includes second heading');
    check('a task is followed by its note and heading', / \(Headings > Second[^)]*\)$/.test(last(shown)), shown.markdown);
    const hidden = await ask('description includes second heading\nhide backlink');
    check('hide backlink leaves that out', hidden.matched === 1 && !hidden.markdown.includes('(Headings'), hidden.markdown);

    const nested = await ask('path includes Tree\nnot done\nshow tree\nhide nested backlink');
    check(
        'hide nested backlink leaves it out below the first level',
        /^- \[ \] Take over the world \(Tree\)$/m.test(nested.markdown) && !/^ +- .*\(Tree\)$/m.test(nested.markdown),
        nested.markdown,
    );

    const temporary = mkdtempSync(join(tmpdir(), 'tasks-names-'));
    try {
        mkdirSync(join(temporary, 'Work'));
        mkdirSync(join(temporary, 'Home'));
        writeFileSync(join(temporary, 'Work', 'List.md'), '- [ ] at work\n');
        writeFileSync(join(temporary, 'Home', 'List.md'), '# To do\n- [ ] at home\n');
        const same = await runQuery([temporary], 'not done\nsort by path');
        check(
            'a note whose name is not unique is shown with its path, as in Obsidian',
            same.markdown === '- [ ] at home (/Home/List.md > To do)\n- [ ] at work (/Work/List.md)',
            same.markdown,
        );

        // Named twice, or together with one of its folders.
        for (const roots of [
            [temporary, `${temporary}/`],
            [temporary, join(temporary, 'Work')],
            [join(temporary, 'Work'), temporary],
        ]) {
            const twice = await runQuery(roots, 'not done');
            check(
                `overlapping roots return a task once (${roots.map((root) => root.slice(temporary.length) || '.').join(' and ')})`,
                twice.total === 2 && twice.problems.length === 0,
                `${twice.total} tasks\n${twice.problems.join('\n')}`,
            );
        }
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
}

console.log('\nA query that asks about its own note');
{
    // There is no such note. With an empty path these used to become filters
    // that match everything.
    for (const line of [
        'path includes {{query.file.path}}',
        'folder includes {{query.file.folder}}',
        "description includes {{query.file.property('project')}}",
        'preset this_file',
        'preset this_folder',
        'preset this_root',
    ]) {
        const outcome = await runQuery([vault], line);
        check(
            `\`${line}\` is an error`,
            outcome.matched === 0 && (outcome.error ?? '').includes('this query is not in a note') &&
                outcome.explanation.includes('this query is not in a note'),
            `${outcome.matched} matches, error: ${outcome.error}`,
        );
    }
    const comment = await runQuery([vault], '# {{query.file.path}}\nnot done');
    check('in a comment it is not', comment.error === null && comment.matched > 0, String(comment.error));
}

console.log('\nA query that fails while running');
{
    const outcome = await runQuery([vault], 'filter by function task.no.such.thing', { enableJs: true });
    const text = report(outcome, false, '', undefined);
    check('the answer says so', outcome.searchError !== null && text.includes('## Error while running'), text);
    check('and does not claim that nothing matched', !/## Matches|No task matches/.test(text), text);
}

console.log('\nLine numbers and headings');
{
    const outcome = await ask('path includes Headings\nsort by function task.lineNumber');
    check('line numbers are real, not 0', outcome.tasks.every((task) => task.lineNumber > 0));
    check(
        'each task has a distinct line number',
        new Set(outcome.tasks.map((task) => task.lineNumber)).size === outcome.tasks.length,
        outcome.tasks.map((task) => `${task.lineNumber}: ${task.description}`).join(' | '),
    );

    const underSecond = await ask('heading includes Second');
    check(
        'heading includes filters correctly',
        underSecond.matched === 1 && descriptions(underSecond)[0].includes('second heading'),
        descriptions(underSecond).join(' | '),
    );
}

console.log('\nList tree');
{
    const outcome = await ask('path includes Tree\nnot done\nshow tree\nhide backlink');
    check(
        'child tasks appear indented under the parent task',
        /- \[ \] Take over the world\n {4}- \[ \] Draft the world domination plan\n {8}- \[ \] Pick a suitably ominous font/.test(
            outcome.markdown,
        ),
        outcome.markdown,
    );
    check(
        'a list item without a checkbox appears as a child too',
        outcome.markdown.includes('An ordinary list item'),
        outcome.markdown,
    );

    const flat = await ask('path includes Tree\nnot done');
    check('without show tree the list stays flat', !/\n {4}- /.test(flat.markdown), flat.markdown);
    check(
        'and a list item without a checkbox comes out only with show tree',
        !flat.markdown.includes('An ordinary list item'),
        flat.markdown,
    );

    // The other half of the boundary in ARCHITECTURE.md: the tree brings what
    // is nested *under* a matching task, never what is around or above it. A
    // matching child of a parent that does not match comes out on its own.
    const child = await ask('path includes Tree\ndescription includes milk\nshow tree\nhide backlink');
    check(
        'a matching child comes out without its parent or its siblings',
        child.markdown.trim() === '- [ ] Buy milk for the victory speech',
        child.markdown,
    );
}

console.log('\nColumn views and group counts');
{
    // Markdown has no columns. What survives of `view columns by` is the
    // grouping — the same headings `group by` writes, and nothing lost.
    const columns = await ask('not done\nview columns by filename');
    const groups = await ask('not done\ngroup by filename');
    check(
        'a column view comes out as the grouping it is built on',
        columns.markdown === groups.markdown && /^#### /m.test(columns.markdown),
        columns.markdown.slice(0, 400),
    );

    const counted = await ask('path includes Tree\nnot done\ngroup by filename\nshow group count');
    check('show group count adds the count to the heading', /^#### .+ \(\d+ tasks?\)$/m.test(counted.markdown), counted.markdown);
    const uncounted = await ask('path includes Tree\nnot done\ngroup by filename');
    check('without it the heading has none', !/\(\d+ tasks?\)/.test(uncounted.markdown), uncounted.markdown);
}

console.log('\nGroup headings as Obsidian displays them');
{
    // The engine puts a sort key in front of some group names as an Obsidian
    // comment (`%%2%%TODO`); Obsidian hides it, and so do we. The order it
    // stood for stays: TODO, DONE, CANCELLED is not alphabetical.
    const byType = await ask('group by status.type\nshow group count');
    const headings = byType.markdown.split('\n').filter((line) => /^#{4,6} /.test(line));
    check(
        'no group heading starts with a sort key',
        headings.length > 0 && headings.every((line) => !/^#{4,6} %%/.test(line)),
        headings.join(' | '),
    );
    check(
        'the groups keep the order the key stood for',
        headings.map((line) => line.replace(/^#+ | \(.*$/g, '')).join(', ') === 'TODO, DONE, CANCELLED',
        headings.join(' | '),
    );
    const byPriority = await ask('not done\ngroup by priority\nshow group count');
    check(
        'a priority group reads as Obsidian shows it, count included',
        /^#### Normal priority \(\d+ tasks?\)$/m.test(byPriority.markdown),
        byPriority.markdown.slice(0, 200),
    );

    // Only a closed comment at the very start is the engine's key. Anything
    // else is the vault's own text, and stays — when unsure, show rather than
    // hide.
    for (const [name, expected] of [
        ['%%1%%High priority', 'High priority'],
        ['%%0%% Invalid due date', 'Invalid due date'],
        ['%%draft%% Plan', 'Plan'],
        ['Mid %%x%% dle', 'Mid %%x%% dle'],
        ['Unclosed %% here', 'Unclosed %% here'],
        ['%%only', '%%only'],
        ['[[%%a%% file]]', '[[%%a%% file]]'],
    ]) {
        check(`'${name}' comes out as '${expected}'`, withoutSortKey(name) === expected, withoutSortKey(name));
    }
}

console.log('\nTab indentation');
{
    // Regression: indentation was measured in columns (tab = 4), the content
    // column in characters. Tab-indented siblings were nested into a staircase.
    const outcome = await ask('path includes Tabs\nnot done\nshow tree\nhide backlink');
    check(
        'tab-indented siblings stay siblings',
        /- \[ \] First child\n {4}- \[ \] Second child\n {8}- \[ \] Grandchild/.test(outcome.markdown),
        outcome.markdown,
    );
    check(
        'a child after a space and a tab hangs off the second parent task',
        /- \[ \] Second parent task\n {4}- \[ \] Child after a space and a tab/.test(outcome.markdown),
        outcome.markdown,
    );
}

console.log('\nDependencies');
{
    const blocked = await ask('path includes Dependencies\nis blocked');
    check(
        'is blocked finds exactly the dependent task',
        blocked.matched === 1 && descriptions(blocked)[0].includes('only afterwards'),
        descriptions(blocked).join(' | '),
    );

    const free = await ask('path includes Dependencies\nis not blocked');
    check('is not blocked leaves the other two', free.matched === 2, descriptions(free).join(' | '));
}

console.log('\nFrontmatter');
{
    // TasksFile replaces `frontmatter.tags` with parseFrontMatterTags(), so the
    // result carries the '#' — exactly as in the plugin.
    const list = await ask("filter by function task.file.property('tags').includes('#project')");
    check('the frontmatter list [project, important] is read', list.matched === 2, descriptions(list).join(' | '));

    const property = await ask("filter by function task.file.property('status') === 'active'");
    check('any other frontmatter property is read as YAML', property.matched === 2, descriptions(property).join(' | '));

    const multiline = await ask("filter by function task.file.tags.includes('#multiline')");
    check('multi-line frontmatter tags are read', multiline.matched === 1, descriptions(multiline).join(' | '));

    const scalar = await ask("filter by function task.file.tags.includes('#scalar')");
    check('a single frontmatter tag (key `tag`) is read', scalar.matched === 1, descriptions(scalar).join(' | '));

    const inline = await ask('tags include #inline');
    check('an inline tag on the task still works', inline.matched === 1, descriptions(inline).join(' | '));
}

console.log('\nGlobal filter');
{
    // At the same time the proof that the process-wide singletons are reset
    // when the vault changes: the vault above has no global filter.
    const outcome = await runQuery([vaultWithFilter], 'not done', { enableJs: true });
    check(
        'a line without the global filter is not a task',
        outcome.total === 1,
        `${outcome.total} tasks: ` + outcome.tasks.map((task) => task.description).join(' | '),
    );
    check(
        'the global filter is removed from the output',
        !/(^|\s)#task(\s|$)/m.test(outcome.markdown),
        outcome.markdown,
    );
    check(
        'the nested tag #task/subitem is left alone',
        outcome.markdown.includes('#task/subitem'),
        outcome.markdown,
    );
    check('other tags are left alone', outcome.markdown.includes('#project'), outcome.markdown);

    const withoutFilter = await runQuery([vault], 'not done', { enableJs: true });
    check(
        'afterwards the vault without a global filter has none again',
        withoutFilter.settings.globalFilter === '',
        `globalFilter=${JSON.stringify(withoutFilter.settings.globalFilter)}`,
    );
}

console.log('\nLimits added to a query');
{
    const run = (filters: string, options: { limit?: number; defaultLimit?: number }) =>
        runQuery([vault], filters, { enableJs: true, ...options });
    const whole = await ask('not done');
    const inQuery = await ask('not done\nlimit 3');
    check('the vault has enough tasks for these checks', whole.matched > 10, String(whole.matched));

    const byDefault = await run('not done', { defaultLimit: 3 });
    check(
        'the default limit cuts a query without one, and says so',
        byDefault.matched === 3 && byDefault.matchedBeforeLimit === whole.matched && byDefault.addedLimit === 3,
        `${byDefault.matched} of ${byDefault.matchedBeforeLimit}, added: ${byDefault.addedLimit}`,
    );
    check(
        'the result is the one the same query gives with that `limit` line',
        byDefault.markdown === inQuery.markdown && byDefault.tasks.length === 3,
        byDefault.markdown,
    );
    check('the explanation names the limit', /At most 3 tasks/.test(byDefault.explanation), byDefault.explanation);

    const exact = await run('not done', { defaultLimit: whole.matched });
    check(
        'a result that just fits is left alone',
        exact.addedLimit === null && exact.markdown === whole.markdown && exact.explanation === whole.explanation,
        `added: ${exact.addedLimit}`,
    );

    const own = await run('not done\nlimit 5', { defaultLimit: 3 });
    check("the query's own limit beats the default", own.matched === 5 && own.addedLimit === null, String(own.matched));

    const lower = await run('not done\nlimit 5', { limit: 2, defaultLimit: 3 });
    check('a lower requested limit beats the query', lower.matched === 2 && lower.addedLimit === 2, String(lower.matched));
    const higher = await run('not done\nlimit 5', { limit: 8, defaultLimit: 3 });
    check('a higher requested limit does not', higher.matched === 5 && higher.addedLimit === null, String(higher.matched));
    const raised = await run('not done', { limit: 8, defaultLimit: 3 });
    check('a requested limit replaces the default', raised.matched === 8 && raised.addedLimit === 8, String(raised.matched));

    const none = await run('not done', { limit: 0 });
    check(
        'limit 0 counts without returning a task',
        none.matched === 0 && none.matchedBeforeLimit === whole.matched && none.tasks.length === 0 && none.markdown === '',
        none.markdown,
    );

    const continued = await run('not done \\', { defaultLimit: 3 });
    check(
        'a query ending in a backslash does not swallow the limit',
        continued.error === null && continued.matched === 3,
        continued.error ?? String(continued.matched),
    );

    const perGroup = await run('not done\ngroup by filename\nlimit groups to 1 task', { defaultLimit: 3 });
    check(
        '`limit groups` alone does not count as a limit on the result',
        perGroup.matched <= 3 && perGroup.addedLimit === 3,
        `${perGroup.matched}, added: ${perGroup.addedLimit}`,
    );

    // The vault's owner may have set a limit for every query.
    const limited = mkdtempSync(join(tmpdir(), 'obsidian-tasks-limit-'));
    try {
        const settingsDir = join(limited, '.obsidian', 'plugins', 'obsidian-tasks-plugin');
        mkdirSync(settingsDir, { recursive: true });
        writeFileSync(join(settingsDir, 'data.json'), JSON.stringify({ globalQuery: 'limit 5' }));
        writeFileSync(join(limited, 'Note.md'), '- [ ] task\n'.repeat(9));
        const global = await runQuery([limited], 'not done', { defaultLimit: 3 });
        check(
            'a limit in the global query beats the default',
            global.matched === 5 && global.addedLimit === null,
            `${global.matched}, added: ${global.addedLimit}`,
        );
        const ignoring = await runQuery([limited], 'ignore global query\nnot done', { defaultLimit: 3 });
        check('unless the query ignores the global query', ignoring.matched === 3, String(ignoring.matched));
    } finally {
        rmSync(limited, { recursive: true, force: true });
    }
}

/** The message of a run that has to fail; empty if it returned a result. */
function refusal(run: Promise<unknown>): Promise<string> {
    return run.then(
        () => '',
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
}

console.log('\nScope');
{
    const whole = await runQuery([vault], 'not done', { enableJs: true });
    const narrow = await runQuery([vault], 'not done', { enableJs: true, scope: 'Subfolder' });

    check(
        'the scope reads fewer files',
        narrow.stats.fileCount < whole.stats.fileCount,
        `${narrow.stats.fileCount} of ${whole.stats.fileCount}`,
    );
    check('there are tasks inside the scope', narrow.total > 0);
    check(
        'only tasks from inside the scope',
        narrow.tasks.every((task) => task.path.startsWith('Subfolder/')),
        narrow.tasks.map((task) => task.path).join(' | '),
    );
    check(
        'paths stay relative to the vault root, not to the scope',
        narrow.tasks.every((task) => !task.path.startsWith('Frontmatter')),
        narrow.tasks.map((task) => task.path).join(' | '),
    );
    check('the scope shows up in the result', narrow.stats.scope === 'Subfolder', String(narrow.stats.scope));
    check('without a scope it stays null', whole.stats.scope === null, String(whole.stats.scope));

    // A mistyped scope would otherwise look like a vault without tasks.
    const missing = await refusal(runQuery([vault], 'not done', { enableJs: true, scope: 'DoesNotExist' }));
    check(
        'a scope that does not exist is an error, not an empty result',
        missing.includes('DoesNotExist: does not exist — this scope was skipped.'),
        missing,
    );
    const inOne = await runQuery([vault, join(vault, 'Subfolder')], 'not done', { enableJs: true, scope: 'Subfolder' });
    check(
        'a scope that only one of two vaults has stays a warning',
        inOne.total > 0 && inOne.problems.length === 1,
        inOne.problems.join('\n'),
    );

    // The commonest first-run mistake: the path to the vault is wrong.
    const noVault = await runQuery([join(vault, 'NoSuchVault')], 'not done', { enableJs: true });
    check(
        'a vault that does not exist is reported as such',
        noVault.problems.length === 1 &&
            noVault.problems[0] === '(the vault root): does not exist — nothing was read from it.',
        noVault.problems.join('\n'),
    );

    const outside = await refusal(
        runQuery([vault], 'not done', { enableJs: true, scope: '../fixture-vault-filter' }),
    );
    check('a scope containing .. does not lead out of the vault', outside.includes('outside'), outside);
}

/**
 * The directory walk is a boundary, and it is not a cliff.
 *
 * Both are regressions. A symbolic link inside the vault used to be followed
 * wherever it pointed, which made `-root` and `-scope` no boundary at all —
 * over HTTP the one that matters. And a directory that could not be scanned
 * threw out of the walk, so one protected folder failed the whole query
 * instead of showing up under "Problems while reading".
 *
 * The fixtures cannot carry either case: an absolute link out of the vault is
 * not portable, and git stores no permissions beyond the execute bit. Hence a
 * throwaway vault built here.
 */
console.log('\nLinks and unreadable directories');
{
    const temporary = mkdtempSync(join(tmpdir(), 'tasks-walk-'));
    const walkVault = join(temporary, 'vault');
    try {
        mkdirSync(join(walkVault, 'Sub'), { recursive: true });
        mkdirSync(join(temporary, 'outside'));
        writeFileSync(join(walkVault, 'Inside.md'), '- [ ] Task inside the vault\n');
        writeFileSync(join(temporary, 'outside', 'Outside.md'), '- [ ] Task outside the vault\n');
        symlinkSync(join(temporary, 'outside'), join(walkVault, 'Escape'));
        symlinkSync(join(temporary, 'outside', 'Outside.md'), join(walkVault, 'EscapingFile.md'));
        symlinkSync(walkVault, join(walkVault, 'Sub', 'Loop'));

        const outcome = await runQuery([walkVault], 'not done');
        check(
            'a link out of the vault is not followed',
            outcome.tasks.every((task) => task.description !== 'Task outside the vault'),
            descriptions(outcome).join(' | '),
        );
        check(
            'the task inside is still found, exactly once',
            descriptions(outcome).filter((text) => text === 'Task inside the vault').length === 1,
            descriptions(outcome).join(' | '),
        );
        check(
            'both escaping links are reported, not passed over in silence',
            outcome.problems.filter((problem) => /^(Escape|EscapingFile\.md): symbolic link leads out/.test(problem))
                .length === 2,
            outcome.problems.join('\n'),
        );
        check(
            'and neither report says where the link pointed',
            outcome.problems.every((problem) => !problem.includes(temporary)),
            outcome.problems.join('\n'),
        );
        check(
            'a link looping back into the vault ends the walk',
            outcome.problems.some((problem) => problem.includes('read already')),
            outcome.problems.join('\n'),
        );

        // Running as root ignores the permission — then there is nothing to test.
        chmodSync(join(walkVault, 'Sub'), 0o000);
        let unreadable = true;
        try {
            readdirSync(join(walkVault, 'Sub'));
            unreadable = false;
        } catch {
            /* as intended: the directory cannot be scanned */
        }
        if (unreadable) {
            const blocked = await runQuery([walkVault], 'not done');
            check(
                'an unreadable directory does not fail the query',
                blocked.tasks.length === 1,
                descriptions(blocked).join(' | '),
            );
            check(
                'an unreadable directory is reported',
                blocked.problems.some((problem) => problem.includes('Sub') && problem.includes('skipped')),
                blocked.problems.join('\n'),
            );
        } else {
            console.log('  skipped an unreadable directory (running with rights that ignore the mode)');
        }
        chmodSync(join(walkVault, 'Sub'), 0o755);
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
}

/**
 * Paths as Windows and macOS spell them.
 *
 * The walk's boundary is the real path of the root, compared as text. On
 * Linux that is exact. On Windows and macOS the file system ignores case,
 * Windows has junctions beside symbolic links, and a vault folder named by a
 * person has spaces and umlauts in it. Each of those could make the boundary
 * leak — a link out that is not recognised as one — or refuse what is inside.
 * CI runs this on all three systems.
 */
console.log('\nPaths as Windows and macOS spell them');
{
    const temporary = mkdtempSync(join(tmpdir(), 'tasks-paths-'));
    // A file name is a note title, so anything a person types can be in it.
    const vaultDir = join(temporary, 'Zoë’s Vault');
    try {
        mkdirSync(join(vaultDir, 'Naïve Folder'), { recursive: true });
        mkdirSync(join(vaultDir, 'Linked'));
        mkdirSync(join(temporary, 'outside'));
        writeFileSync(join(vaultDir, 'Café with spaces.md'), '- [ ] Task in an awkward path\n');
        writeFileSync(join(vaultDir, 'Naïve Folder', 'Deeper.md'), '- [ ] Task one level down\n');
        writeFileSync(join(vaultDir, 'Linked', 'Linked.md'), '- [ ] Task behind an inner link\n');
        // A Mac or an iPhone may store an accent decomposed: "e" plus a
        // combining acute, not "é". It looks the same and is another string.
        writeFileSync(join(vaultDir, 'Decomposed Cafe\u0301.md'), '- [ ] Task in a decomposed file name\n');
        mkdirSync(join(vaultDir, 'Re\u0301sume\u0301s'));
        writeFileSync(join(vaultDir, 'Re\u0301sume\u0301s', 'Plain.md'), '- [ ] Task in a decomposed folder name\n');
        writeFileSync(join(temporary, 'outside', 'Outside.md'), '- [ ] Task outside the vault\n');
        // A junction on Windows; elsewhere the type is ignored and this is an
        // ordinary directory link, which the walk must treat the same way.
        symlinkSync(join(temporary, 'outside'), join(vaultDir, 'Junction'), 'junction');
        // A link that stays inside: not "leading out", only read once.
        symlinkSync(join(vaultDir, 'Linked'), join(vaultDir, 'Inner'), 'junction');
        // iCloud Drive before macOS 14: a note not downloaded yet.
        writeFileSync(join(vaultDir, 'Naïve Folder', '.Cloud.md.icloud'), 'bplist00');

        const expected = [
            'Task behind an inner link',
            'Task in a decomposed file name',
            'Task in a decomposed folder name',
            'Task in an awkward path',
            'Task one level down',
        ];
        const sameTasks = (outcome: QueryOutcome) =>
            JSON.stringify(descriptions(outcome).sort()) === JSON.stringify(expected);
        // The inner link and its target are one directory: exactly one of the
        // two is reported as read already, named inside the vault — not
        // refused as leading out, not ignored, not "(outside the vault)".
        const innerReadOnce = (outcome: QueryOutcome) =>
            outcome.problems.filter((problem) =>
                /^(Inner|Linked): leads to (Inner|Linked), which was read already/.test(problem),
            ).length === 1 &&
            outcome.problems.every((problem) => !/^(Inner|Linked)/.test(problem) || !problem.includes('leads out'));

        const outcome = await runQuery([vaultDir], 'not done');
        check('accents and spaces in the vault path: every task inside is found once', sameTasks(outcome),
            descriptions(outcome).join(' | '));
        check(
            'a junction out of the vault is not followed, and is reported',
            outcome.problems.some((problem) => /^Junction: symbolic link leads out/.test(problem)),
            outcome.problems.join('\n'),
        );
        check('a link that stays inside is read once and named inside the vault', innerReadOnce(outcome),
            outcome.problems.join('\n'));
        check(
            'an iCloud placeholder is reported under its note, not skipped in silence',
            outcome.problems.includes('Naïve Folder/Cloud.md: not downloaded from iCloud — any tasks in it are missing.'),
            outcome.problems.join('\n'),
        );
        check(
            'the task paths are vault-relative, accents and all',
            outcome.tasks.some((task) => task.path === 'Naïve Folder/Deeper.md'),
            outcome.tasks.map((task) => task.path).join(' | '),
        );
        check(
            'a file name with a decomposed accent is read, its path in composed form as Obsidian has it',
            outcome.tasks.some((task) => task.path === 'Decomposed Café.md') &&
                outcome.problems.every((problem) => !problem.includes('Decomposed')),
            `${outcome.tasks.map((task) => task.path).join(' | ')}\n${outcome.problems.join('\n')}`,
        );
        // What a user types is composed. Obsidian finds these notes with it
        // (checked in Obsidian 2026-12-21), so the server must too.
        for (const [query, found] of [
            ['path includes Decomposed Café', 'Task in a decomposed file name'],
            ['filename includes Decomposed Café', 'Task in a decomposed file name'],
            ['folder includes Résumés', 'Task in a decomposed folder name'],
        ]) {
            const typed = await runQuery([vaultDir], query);
            check(`\`${query}\`, typed the usual way, finds the decomposed name`,
                descriptions(typed).join() === found, descriptions(typed).join(' | '));
        }

        // -scope names a folder inside the vault. One that is itself a link
        // out of it passed the text check and was then read in full, with no
        // report: the walk took the link's target as its boundary.
        const scoped = await refusal(runQuery([vaultDir], 'not done', { scope: 'Junction' }));
        check(
            'a scope that is a link out of the vault is refused, and says so',
            scoped.includes("scope 'Junction' leads outside the vault — skipped."),
            scoped,
        );
        const scopedInside = await runQuery([vaultDir], 'not done', { scope: 'Inner' });
        check(
            'a scope that is a link staying inside is read',
            descriptions(scopedInside).join() === 'Task behind an inner link',
            `${descriptions(scopedInside).join(' | ')}\n${scopedInside.problems.join('\n')}`,
        );

        // Only where the file system ignores case can the root be named in
        // another spelling at all; on Linux the variant does not exist.
        const variants = [vaultDir.toUpperCase(), vaultDir.toLowerCase()].filter((variant) => variant !== vaultDir);
        if (variants.some((variant) => existsSync(variant))) {
            for (const variant of variants.filter((path) => existsSync(path))) {
                const spelled = await runQuery([variant], 'not done');
                const label = variant === vaultDir.toUpperCase() ? 'upper case' : 'lower case';
                check(`the root in ${label}: the same tasks`, sameTasks(spelled), descriptions(spelled).join(' | '));
                check(
                    `the root in ${label}: the junction out is still refused`,
                    spelled.problems.some((problem) => /^Junction: symbolic link leads out/.test(problem)) &&
                        spelled.tasks.every((task) => task.description !== 'Task outside the vault'),
                    spelled.problems.join('\n'),
                );
                check(`the root in ${label}: the inner link is read once, named inside`, innerReadOnce(spelled),
                    spelled.problems.join('\n'));
            }
        } else {
            console.log('  skipped the root in another case (this file system tells case apart)');
        }
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
}

/**
 * An error message is a disclosure path — the one built from whatever went
 * wrong rather than from the result, and therefore the one nobody reviews.
 *
 * Every entry in `problems` used to name an **absolute** path while the result
 * named vault-relative ones, and `errorReporter` quoted the line that failed
 * to parse **verbatim** — a line that passed neither the global filter nor the
 * query, arriving through the back door. Reporting less was never the fix; the
 * facts below are all still reported, in the vault's own terms.
 *
 * The check belongs here and not only where a report is printed, so that a
 * later `problems.push()` somewhere new fails this rather than passing
 * unnoticed. It also covers the two walk paths that nothing else reaches: a
 * broken link, and a file that cannot be read once the walk has listed it.
 */
console.log("\nProblems are said in the vault's own terms");
{
    // A vault can be a whole drive: `D:\` already ends in the separator.
    const top = resolve('/');
    check('a file on a drive is inside it', isInside(join(top, 'Note.md'), top));
    check('and is named relative to it', vaultRelative(join(top, 'Sub', 'Note.md'), top) === 'Sub/Note.md');
    check('a folder with a longer name is still outside', !isInside(join(top, 'Vault2'), join(top, 'Vault')));
}
{
    const temporary = mkdtempSync(join(tmpdir(), 'tasks-settings-'));
    try {
        const settingsDir = join(temporary, '.obsidian', 'plugins', 'obsidian-tasks-plugin');
        mkdirSync(settingsDir, { recursive: true });
        writeFileSync(join(settingsDir, 'data.json'), '{"globalFilter": #private-filter}');
        writeFileSync(join(temporary, 'Bom.md'), '\uFEFF---\ntags: [marked]\n---\n- [ ] Task behind a byte order mark\n');
        const outcome = await runQuery([temporary], 'not done');
        const warning = outcome.settings.warnings.join('\n');
        check(
            'broken settings are reported without quoting them',
            warning.includes('not valid JSON') && !warning.includes('private'),
            warning,
        );
        const marked = await runQuery([temporary], "filter by function task.file.tags.includes('#marked')", { enableJs: true });
        check('a byte order mark does not hide the frontmatter', marked.matched === 1, String(marked.matched));
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }
}
{
    const temporary = mkdtempSync(join(tmpdir(), 'tasks-reports-'));
    const reportVault = join(temporary, 'Vault');
    const secret = 'A line nobody outside this vault may read';
    try {
        mkdirSync(reportVault, { recursive: true });
        writeFileSync(join(reportVault, 'Readable.md'), '- [ ] A task that can be read\n');
        writeFileSync(join(reportVault, 'Locked.md'), `- [ ] ${secret}\n`);
        symlinkSync(join(temporary, 'nothing-is-here'), join(reportVault, 'Broken.md'));

        chmodSync(join(reportVault, 'Locked.md'), 0o000);
        let unreadable = true;
        try {
            readFileSync(join(reportVault, 'Locked.md'), 'utf8');
            unreadable = false;
        } catch {
            /* as intended: the file cannot be read */
        }

        const outcome = await runQuery([reportVault], 'not done');
        const problems = outcome.problems.join('\n');

        check(
            'a broken link is reported, not thrown',
            outcome.problems.some((problem) => problem.startsWith('Broken.md: ENOENT')),
            problems,
        );
        if (unreadable) {
            check(
                'a file that cannot be read is reported, and the rest is still read',
                outcome.problems.some((problem) => problem.startsWith('Locked.md: EACCES')) &&
                    descriptions(outcome).join() === 'A task that can be read',
                `${problems}\n${descriptions(outcome).join(' | ')}`,
            );
            check('and its content does not come out with the report', !problems.includes(secret), problems);
        } else {
            console.log('  skipped an unreadable file (running with rights that ignore the mode)');
        }
        check(
            'no problem names an absolute path',
            !outcome.problems.some(namesAnAbsolutePath),
            problems,
        );
        check(
            'no problem names the directory the vault sits in',
            !problems.includes(temporary),
            problems,
        );
        check(
            'no settings warning names an absolute path',
            !outcome.settings.warnings.some(namesAnAbsolutePath),
            outcome.settings.warnings.join('\n'),
        );
        check(
            'the settings file, where there is one, is named relative to the root',
            (await runQuery([vault], 'not done')).settings.settingsFile ===
                '.obsidian/plugins/obsidian-tasks-plugin/data.json',
            String((await runQuery([vault], 'not done')).settings.settingsFile),
        );
    } finally {
        chmodSync(join(reportVault, 'Locked.md'), 0o644);
        rmSync(temporary, { recursive: true, force: true });
    }
}

/**
 * A path is absolute if a `/` (or `C:\`) starts a word. Vault-relative paths
 * such as `Sub/Loop` have their slashes inside one.
 */
function namesAnAbsolutePath(text: string): boolean {
    return /(^|[\s'"(])([A-Za-z]:)?[\\/][^\s'"`)]/.test(text);
}

console.log('\nCarriage-return line endings (CRLF)');
{
    // Regression: without CRLF normalisation the line analysis recognised
    // neither headings nor list items. A file from Windows then yielded
    // **zero** tasks — silently, without a message.
    const outcome = await ask('path includes Line-Endings\nshow tree\nhide backlink');
    check('tasks from a CRLF file are found', outcome.total > 0 && outcome.matched === 4, String(outcome.matched));
    check(
        'no carriage return in the description',
        outcome.tasks.every((task) => !task.description.includes('\r')),
        JSON.stringify(descriptions(outcome)),
    );
    check(
        'the tree is right in a CRLF file as well',
        /- \[ \] Task with a carriage return\n {4}- \[ \] Child with a carriage return\n {4}- \[ \] Sibling with a carriage return/.test(
            outcome.markdown,
        ),
        outcome.markdown,
    );

    const heading = await ask('path includes Line-Endings\nheading includes CRLF');
    check('the heading of a CRLF file counts as a heading', heading.matched === 4, String(heading.matched));
}

console.log('\nBlock quotes and callouts');
{
    const outcome = await ask('path includes Quotes\nnot done\nshow tree\nhide backlink');
    check('tasks inside a callout are found', outcome.markdown.includes('Task in the callout'), outcome.markdown);
    check('tasks inside a block quote are found', outcome.markdown.includes('Task in the quote'), outcome.markdown);
    check(
        'the tree inside the callout is right',
        /- \[ \] Task in the callout\n {4}- \[ \] Child in the callout\n {4}- \[ \] Sibling in the callout/.test(
            outcome.markdown,
        ),
        outcome.markdown,
    );
}

console.log('\nNumbered lists as parents');
{
    // The content column depends on the width of the list marker: `10.` is
    // three characters wide, `-` is one. Comparing indentation alone turns
    // siblings into a staircase.
    const outcome = await ask('path includes Numbered\nnot done\nshow tree\nhide backlink');
    check(
        'children under a single digit stay siblings',
        /- \[ \] Child under a single digit\n- \[ \] Sibling under a single digit/.test(outcome.markdown),
        outcome.markdown,
    );
    check(
        'the same under a two-digit number',
        outcome.markdown.includes('Child under a two-digit number'),
        outcome.markdown,
    );
}

console.log('\nDeep nesting and mixed list markers');
{
    const outcome = await ask('path includes Nesting\nnot done\nshow tree\nhide backlink');
    check('six levels stay six levels', /\n {20}- \[ \] Level six/.test(outcome.markdown), outcome.markdown);
    check(
        'asterisks and plus signs carry the tree just as well',
        /- \[ \] Asterisk as the list marker\n {4}- \[ \] Plus sign as a child\n {4}- \[ \] Plus sign as a sibling/.test(
            outcome.markdown,
        ),
        outcome.markdown,
    );
}

console.log('\nEmoji, combining marks and tags mid-line');
{
    const outcome = await ask('path includes Special-Characters\nnot done');
    check(
        'combining marks survive',
        descriptions(outcome).some((text) => text.includes('égalité')),
        JSON.stringify(descriptions(outcome)),
    );
    check(
        'typographic punctuation survives',
        descriptions(outcome).some((text) => text.includes('…') && text.includes('—')),
        JSON.stringify(descriptions(outcome)),
    );
    const tag = await ask('path includes Special-Characters\ntag includes #ontheroad');
    check('a tag in the middle of the text is found', tag.matched === 1, String(tag.matched));
}

/**
 * Non-Latin scripts, in file names as well as in task text and tags.
 *
 * Everything downstream — reading the file, the tag regex in
 * `src/metadata.ts`, the description, the round trip back to Markdown —
 * works per code point, not per byte. These fixtures are what says so.
 *
 * The scripts are picked for what they stress, not for reach: combining
 * marks (Hebrew niqqud), an invisible format character (the Persian
 * zero-width non-joiner), right-to-left writing, and scripts without
 * letter case or word spaces.
 */
console.log('\nWriting systems');
{
    const cases: { file: string; text: string; tag: string; open?: number }[] = [
        { file: 'Deutsch', text: 'Größenwahn in angemessener Größe üben', tag: '#größenwahn' },
        { file: 'Français', text: "Conquérir le monde avant l'apéro", tag: '#mégalomanie' },
        { file: 'Português', text: 'ênfase, âmbito global e um mínimo de modéstia', tag: '#ambição' },
        // One task more than the others: the extra line is deliberate, and
        // the count below is what keeps it from being lost unnoticed.
        { file: 'Українська', text: 'Відновити територіальну цілісність у повному обсязі', tag: '#мегаломанія', open: 6 },
        { file: '日本語', text: '世界征服をする', tag: '#野望' },
        { file: '中文', text: '征服世界，最好在周末之前', tag: '#雄心壮志' },
        // Right-to-left, with a zero-width non-joiner inside the word.
        { file: 'فارسی', text: 'نوشتن بیانیه با نیم\u200cفاصله و خط خوش', tag: '#بلندپروازی' },
        // Right-to-left, with combining niqqud on the letters.
        { file: 'עברית', text: 'לכתוב מניפסט מְנֻקָּד כהלכה', tag: '#שאפתנות' },
        { file: '한국어', text: '주말까지 세계를 정복하기', tag: '#야망' },
        // Dotless ı and dotted İ: the classic case-folding trap, and
        // `includes` matches case-insensitively.
        { file: 'Türkçe', text: 'Rahat bir taht ısmarlamak', tag: '#hırs' },
        // Written without spaces between words, with vowels and tone marks
        // stacked above and below the consonants.
        { file: 'ภาษาไทย', text: 'เขียนแถลงการณ์ให้ยิ่งใหญ่', tag: '#ความทะเยอทะยาน' },
    ];

    for (const { file, text, tag, open: expectedOpen = 5 } of cases) {
        const outcome = await ask(`path includes Languages/${file}\nnot done`);
        check(
            `${file}: the file is found under its own name and holds tasks`,
            outcome.matched === expectedOpen,
            `${outcome.matched} tasks: ` + descriptions(outcome).join(' | '),
        );
        check(
            `${file}: the task text comes through unharmed`,
            descriptions(outcome).some((description) => description.includes(text)),
            JSON.stringify(descriptions(outcome)),
        );

        const tagged = await ask(`path includes Languages/${file}\ntag includes ${tag}`);
        check(`${file}: a tag in this script is found`, tagged.matched === 1, String(tagged.matched));
    }

    const tree = await ask('path includes Languages/日本語\nnot done\nshow tree\nhide backlink');
    check(
        'the tree works in Japanese too',
        /- \[ \] 世界征服をする 🌍\n {4}- \[ \] 征服計画書を書く/.test(tree.markdown),
        tree.markdown,
    );

    // Not just the file name and the tag: the search text itself has to
    // arrive in the filter unharmed. `includes` compares case-insensitively,
    // which is where accents and dotless ı get interesting.
    const searches: [string, number, string][] = [
        ['牛乳', 1, 'Japanese: buy milk'],
        ['猫粮', 1, 'Chinese: buy cat food'],
        ['ısmarlamak', 1, 'Turkish: the dotless ı in the search text'],
        ['CONQUÉRIR', 1, 'French: accented capitals fold to lower case'],
        ['ração', 1, 'Portuguese: til and cedilla in the search text'],
        ['חלב', 1, 'Hebrew: right-to-left search text'],
        ['شیر', 1, 'Persian: right-to-left search text'],
        ['ซื้อนม', 1, 'Thai: a word not delimited by spaces'],
        ['우유', 1, 'Korean: buy milk'],
    ];
    for (const [needle, expected, label] of searches) {
        const found = await ask(`description includes ${needle}`);
        check(`description includes — ${label}`, found.matched === expected, `${found.matched}: ` + descriptions(found).join(' | '));
    }

    // The language files are built alike, so the totals catch a file that
    // silently fails to parse: five open tasks each (Ukrainian has six) and
    // exactly one done task.
    const expectedOpen = cases.reduce((sum, { open = 5 }) => sum + open, 0);
    const open = await ask('path includes Languages/\nnot done');
    const done = await ask('path includes Languages/\ndone');
    check(
        `all ${cases.length} language files together hold ${expectedOpen} open and ${cases.length} done tasks`,
        open.matched === expectedOpen && done.matched === cases.length,
        `${open.matched} open, ${done.matched} done`,
    );
}

/**
 * The example queries have to keep working.
 *
 * They are the first thing anybody runs, and they are the one part of the
 * repo that speaks the submodule's language directly: an instruction renamed
 * or dropped by a `git submodule update --remote` shows up here and nowhere
 * else. Only parsing is checked — what the queries return depends on the
 * vault and on today's date.
 */
console.log('\nExample queries');
{
    const files = readdirSync(examplesDir).filter((name) => name.endsWith('.txt')).sort();
    check('there are example queries at all', files.length > 0, examplesDir);

    for (const name of files) {
        const source = readFileSync(join(examplesDir, name), 'utf8');
        const outcome = await runQuery([vault], source, { enableJs: true });
        check(`examples/${name}: every line understood`, outcome.error === null, outcome.error ?? '');
        check(`examples/${name}: runs without a search error`, outcome.searchError === null, outcome.searchError ?? '');
    }
}

/**
 * The skills teach a calling agent how to query, mostly by example. An
 * example the engine does not understand would be worse than none: the agent
 * copies it, the query is refused, and the skill has taught a mistake. So
 * every ```tasks block in a skill runs here, with JavaScript off as on the
 * MCP server.
 */
console.log('\nQueries in the skills');
{
    const skillsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'skills');
    const skills = readdirSync(skillsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();
    check('there are skills at all', skills.length > 0, skillsDir);

    for (const skill of skills) {
        const file = join(skillsDir, skill, 'SKILL.md');
        check(`skills/${skill}: has a SKILL.md`, existsSync(file));
        if (!existsSync(file)) continue;

        // A checkout with CRLF line endings must not make every block vanish.
        const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
        const name = /^name:\s*(\S+)\s*$/m.exec(frontmatter)?.[1];
        check(`skills/${skill}: the name in the frontmatter is the directory's`, name === skill, `name: ${name}`);

        const blocks = [...text.matchAll(/^```tasks\n([\s\S]*?)^```$/gm)].map((match) => match[1]);
        check(`skills/${skill}: has example queries`, blocks.length > 0);
        // A fence spelled slightly differently (indented, `Tasks`, trailing
        // space) would not be extracted and so never checked — silently.
        const fences = text.split('\n').filter((line) => /^\s*```+\s*tasks\s*$/i.test(line)).length;
        check(
            `skills/${skill}: every tasks block is spelled so that it is checked`,
            fences === blocks.length,
            `${fences} fences, ${blocks.length} checked`,
        );

        for (const [index, source] of blocks.entries()) {
            const label = `skills/${skill}, query ${index + 1}`;
            const outcome = await runQuery([vault], source, { enableJs: false });
            check(`${label}: every line understood`, outcome.error === null, `${source}\n${outcome.error ?? ''}`);
            check(`${label}: runs without a search error`, outcome.searchError === null, outcome.searchError ?? '');
        }
    }
}

/**
 * The repository's own TODO list is a vault too.
 *
 * `docs/TODO.md` is written in the Tasks format, which makes it a smoke test
 * that needs no vault at all: if the build cannot read tasks out of a folder
 * of ordinary notes, this fails before anybody gets as far as their own
 * vault. Only that much is asserted — the file is short, and it gets shorter
 * as items are ticked off, so any expectation about its contents would be
 * wrong within a month.
 */
console.log('\nThe repository as a vault (docs/)');
{
    const docsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'docs');
    const source = readFileSync(join(examplesDir, 'todo.txt'), 'utf8');
    const outcome = await runQuery([docsDir], source);

    check('docs/ is read without problems', outcome.problems.length === 0, outcome.problems.join('\n'));
    check('the TODO list yields tasks', outcome.total > 0, `${outcome.total} tasks`);
    check('and some of them are still open', outcome.matched > 0, `${outcome.matched} matched`);
}

/**
 * `--summary` has to stay airtight.
 *
 * A vault is private, and the normal output quotes the notes it read. The
 * flag exists so that output can leave the machine — a bug report, a CI log,
 * a terminal shared with a language model — without anybody having to
 * remember to redact. A promise like that is worth nothing unless something
 * checks it, so this drives the real CLI and reads what actually lands on
 * stdout.
 */
console.log('\nDiscretion (--summary)');
{
    const cli = resolve(dirname(fileURLToPath(import.meta.url)), 'cli.js');
    const run = (args: string[]) =>
        execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    const queryFile = join(examplesDir, 'overdue-and-undated.txt');
    const loud = run([vault, queryFile]);
    const quiet = run(['--summary', vault, queryFile]);

    // The premise: without the flag the task text really is in the output.
    check('without --summary the task lines are printed', loud.includes('Take over the world'), loud.slice(0, 400));

    check(
        'with --summary no task text reaches stdout',
        !quiet.includes('Take over the world') && !quiet.includes('Buy milk'),
        quiet,
    );
    check('with --summary the counts survive', /Matches: \d+ of \d+ tasks/.test(quiet), quiet);

    // The check run must not name notes either: paths are note titles.
    const checked = run(['--check', '--summary', vault]);
    check(
        'with --summary the check names no note',
        !/[\w-]+\.md/.test(checked),
        checked,
    );
    check('with --summary the check still counts', /\d+ files, \d+ tasks/.test(checked), checked);
}

/**
 * The bundles carry the engine and every runtime dependency; their licences
 * ask for the notices to travel with them. The build writes the file and
 * fails if a licence is missing — this checks that it is really there.
 */
console.log('\nThird-party notices');
{
    const dist = dirname(fileURLToPath(import.meta.url));
    const notices = join(dist, 'THIRD_PARTY_NOTICES.md');
    const text = existsSync(notices) ? readFileSync(notices, 'utf8') : '';
    check('dist/THIRD_PARTY_NOTICES.md is written by the build', text.length > 0);
    check(
        "it carries the engine's copyright",
        text.includes('Copyright (c) 2021 Clare Macrae, Ilyas Landikov and Martin Schenck'),
    );
    for (const name of ['@modelcontextprotocol/server', 'zod', 'moment', 'chrono-node', 'i18next']) {
        check(`it names ${name}`, new RegExp(`^## ${name} \\d`, 'm').test(text));
    }

    const cli = join(dist, 'cli.js');
    const shown = execFileSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
    check('the CLI answers --version', /^obsidian-tasks-engine-mcp \S+ \(Obsidian Tasks \S+\)$/.test(shown.trim()), shown);
}

/**
 * The version named in the README has to be the version in the submodule.
 *
 * Prose that repeats a fact recorded elsewhere goes stale — the pin moves
 * and nobody thinks of the README. Rather than leave that to memory, the
 * claim is checked: `manifest.json` is a tracked file, so it is there even
 * in the `--depth 1` clone docs/SETUP.md suggests, and no git or tags are
 * needed to read it.
 */
console.log('\nThe version in the README');
{
    const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const { version } = JSON.parse(
        readFileSync(join(root, 'vendor', 'obsidian-tasks', 'manifest.json'), 'utf8'),
    ) as { version: string };
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    const claimed = /\*\*obsidian-tasks (\d+\.\d+\.\d+)\*\*/.exec(readme)?.[1] ?? null;

    check(
        `the README names the submodule's version (${version})`,
        claimed === version,
        claimed === null
            ? 'README.md names no tested obsidian-tasks version — expected a line ' +
              `containing "**obsidian-tasks ${version}**".`
            : `README.md says ${claimed}, the submodule is at ${version}. Update that line.`,
    );

    // The badge at the top repeats the version, so it is held to the same claim.
    const badge = /img\.shields\.io\/badge\/Obsidian%20Tasks-(\d+\.\d+\.\d+)-/.exec(readme)?.[1] ?? null;
    check(
        `the README badge names the submodule's version (${version})`,
        badge === version,
        badge === null
            ? 'README.md has no Obsidian Tasks version badge — expected ' +
              `"img.shields.io/badge/Obsidian%20Tasks-${version}-".`
            : `the README badge says ${badge}, the submodule is at ${version}. Update the badge.`,
    );

    // The documentation pins this package's version in every command it shows,
    // so that an update is the reader's decision. Every pin has to name the
    // version being released — bumping package.json without these pages would
    // hand readers the previous release.
    const { version: ownVersion } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        version: string;
    };
    for (const page of ['README.md', 'docs/SETUP.md', 'docs/USAGE.md']) {
        const text = readFileSync(join(root, page), 'utf8');
        const pins = [...text.matchAll(/obsidian-tasks-engine-mcp@(\d+\.\d+\.\d+)/g)].map((match) => match[1]);
        const stale = [...new Set(pins.filter((pin) => pin !== ownVersion))];
        check(
            `every version ${page} names is this one (${ownVersion}, ${pins.length} places)`,
            pins.length > 0 && stale.length === 0,
            pins.length === 0
                ? `${page} names no obsidian-tasks-engine-mcp@VERSION — its commands should pin one.`
                : `${page} still names ${stale.join(', ')}. Replace with ${ownVersion}.`,
        );
    }

    // The entry in the MCP Registry names the version twice, and the registry
    // compares its name with `mcpName` in the published package.
    const { mcpName } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { mcpName: string };
    const entry = JSON.parse(readFileSync(join(root, 'server.json'), 'utf8')) as {
        name: string;
        version: string;
        description: string;
        packages: { version: string }[];
    };
    check('server.json has the name from package.json', entry.name === mcpName, entry.name);
    check(
        `every version server.json names is this one (${ownVersion})`,
        [entry.version, ...entry.packages.map((item) => item.version)].every((version) => version === ownVersion),
        `${entry.version}, ${entry.packages.map((item) => item.version).join(', ')}`,
    );
    check('its description fits the 100 characters allowed', entry.description.length <= 100, String(entry.description.length));
}

/**
 * `src/date-notes.ts` repeats how the engine finds a date in a line. These
 * checks hold the copy against the engine, and after a submodule bump they are
 * what says that it has to be looked at again (CONTRIBUTING.md, "Keeping the
 * submodule current").
 */
console.log('\nDate filters read differently');
{
    // The two files it repeats. If one of these fails, compare the change with
    // `usedText()` and `problemWith()`, then enter the new value here.
    const engine = resolve(vault, '..', '..', 'vendor', 'obsidian-tasks');
    for (const [file, expected] of [
        ['src/Query/Filter/DateField.ts', '1c5462ca0c824a31'],
        ['src/DateTime/DateParser.ts', '2dd3e91d46db90be'],
    ]) {
        // Without carriage returns: git may add them on Windows.
        const text = readFileSync(join(engine, file), 'utf8').replace(/\r/g, '');
        const actual = createHash('sha256').update(text).digest('hex').slice(0, 16);
        check(
            `${file} is the version src/date-notes.ts was written against`,
            actual === expected,
            `now ${actual}: compare the change with src/date-notes.ts, then update the value in this test`,
        );
    }

    // The line, what the note says, and how the engine has to read the line
    // for that note to be true.
    const noted: [string, string, string][] = [
        ['due befor 2026-12-24', '`befor` is ignored', 'due date is on 2026-12-24'],
        ['due by 2026-12-24', '`by` is ignored', 'due date is on 2026-12-24'],
        ['due not before 2026-12-24', '`not before` is ignored', 'due date is on 2026-12-24'],
        ['due date is before 2026-12-24', '`date is before` is ignored', 'due date is on 2026-12-24'],
        ['happens < 2026-12-24', '`<` is ignored', 'due, start or scheduled date is on 2026-12-24'],
        ['due before 2026-12-31 and after 2026-12-01', '`and after` is ignored', 'due date is before 2026-12-01'],
        ['due before the end of this month', '`the end of` is ignored', 'due date is before'],
        ['due this week or next week', '`or next week` is ignored', 'due date is between'],
        ['due monday or friday', '`or` is ignored', 'due date is between'],
        ['due 2026-12-01 to 2026-12-31', 'only the first of the two dates', 'due date is on 2026-12-01'],
        ['due from today to 2099-12-31', 'only the first of the two dates', 'due date is on'],
        ['due within 7 days', '`within 7 days` is taken as a single day', 'due date is on'],
        ['due in the next 7 days', '`next 7 days` is taken as a single day', 'due date is on'],
        ['done last 7 days', '`last 7 days` is taken as a single day', 'done date is on'],
        ['done in the last 24 hours', '`last 24 hours` is taken as a single day', 'done date is on'],
        ['due for a week', '`for a week` is taken as a single day', 'due date is on'],
        ['due monday and friday', '`and` is ignored', 'due date is between'],
        ['due 2026-12-01, 2026-12-15', '`,` is ignored', 'due date is between: 2026-12-01'],
        ['due until 2026-12-01 2026-12-31', '`until` is ignored', 'due date is between: 2026-12-01'],
        ['due 2026-12-01 2026-12-10 2026-12-31', '`2026-12-31` is ignored', 'due date is between: 2026-12-01'],
        ['due 2026-12-01 2026-12-10 to 2026-12-31', 'only `2026-12-01` and the date after it', 'due date is between: 2026-12-01'],
        ['due by 2026-12-01 or so', '`by` and `or so` are ignored', 'due date is on 2026-12-01'],
        ['due 2001-01-01 (Monday)', '`(Monday)` is taken as a second date', 'due date is between: 2001-01-01'],
        ['due only 2026-12-24', 'of `only`, only `on` is used', 'due date is on 2026-12-24'],
        ['due this weekend', 'of `this weekend`, only `this week` is used', 'due date is between'],
        ['due This Week', '`This Week` is taken as a single day', 'due date is on'],
        ['due December 2026', '`December 2026` is taken as a single day', 'due date is on 2026-12-01'],
        ['due after December 2026', '`December 2026` is taken as a single day', 'due date is after 2026-12-01'],
    ];
    for (const [line, problem, reading] of noted) {
        const { error, dateNotes } = await explainOnly([vault], line);
        const [note] = dateNotes;
        check(
            line,
            error === null && dateNotes.length === 1 && note.problem.includes(problem) && note.reading.startsWith(reading),
            error ?? (JSON.stringify(dateNotes) || 'no note'),
        );
    }

    const plain = [
        'due tomorrow',
        'due the 2026-12-24',
        'due `2026-12-24`',
        'due on Friday, 25 December 2026',
        'due in 7 days',
        'due before in 7 days',
        'done after 7 days ago',
        'due before December 2026',
        'due 2026-12',
        'due 2026-12-01 2026-12-31',
        'due between 2026-12-01 and 2026-12-31',
        'due from 2026-12-01 until 2026-12-31',
        'due today or tomorrow',
        'due today and tomorrow',
        'done after last 7 days',
        'done 2 hours ago',
        'due date is invalid',
        'no due date',
        'description includes (due by friday)',
        '(due before tomorrow) AND (NOT (scheduled this week))',
    ];
    for (const line of plain) {
        const { error, dateNotes } = await explainOnly([vault], line);
        check(`no note: ${line}`, error === null && dateNotes.length === 0, error ?? JSON.stringify(dateNotes));
    }

    const combined = await explainOnly([vault], '(due by friday) AND ((due within 7 days) OR (no due date))');
    check(
        'the parts of a boolean combination are checked one by one',
        combined.dateNotes.map((note) => note.instruction).join('|') === 'due by friday|due within 7 days',
        JSON.stringify(combined.dateNotes),
    );

    // Lines from the vault's settings: the caller did not write them.
    const temporary = mkdtempSync(join(tmpdir(), 'tasks-dates-'));
    try {
        const settingsDir = join(temporary, '.obsidian', 'plugins', 'obsidian-tasks-plugin');
        mkdirSync(settingsDir, { recursive: true });
        writeFileSync(
            join(settingsDir, 'data.json'),
            JSON.stringify({ globalQuery: 'due by friday', presets: { soon: 'due within 7 days' } }),
        );
        writeFileSync(join(temporary, 'List.md'), '- [ ] something\n');

        const inherited = await runQuery([temporary], 'not done');
        check(
            "a line of the vault's global query is marked as such",
            inherited.dateNotes.length === 1 && inherited.dateNotes[0].fromGlobalQuery,
            JSON.stringify(inherited.dateNotes),
        );
        const said = report(inherited, false, 'not done', undefined);
        check(
            'and the caller is not told to rewrite it',
            said.includes("The vault's global query") && !said.includes('rewrite them'),
            said,
        );
        const ignoring = await explainOnly([temporary], 'ignore global query\nnot done');
        check('no note on a global query that is not in force', ignoring.dateNotes.length === 0);

        const preset = await explainOnly([temporary], 'ignore global query\npreset soon');
        check(
            'a line from a preset names the preset',
            preset.dateNotes.length === 1 &&
                preset.dateNotes[0].expandedFrom === 'preset soon' &&
                !preset.dateNotes[0].fromGlobalQuery,
            JSON.stringify(preset.dateNotes),
        );
    } finally {
        rmSync(temporary, { recursive: true, force: true });
    }

    // A mistake in the notes must not cost the result, nor go unsaid.
    const query = new Query('due tomorrow');
    fieldCreators.unshift(() => {
        throw new Error('broken on purpose');
    });
    try {
        const notes = dateNotes(query, query);
        check(
            'a check that fails is reported as a note, not as an error',
            notes.length === 1 && notes[0].problem.includes('could not check'),
            JSON.stringify(notes),
        );
    } finally {
        fieldCreators.shift();
    }

    // The engine's own documentation comes with the submodule, so date syntax
    // that a bump brings is in here too — and must not get a note. Taken are
    // whole lines and `inline code`, as far as they run as a filter.
    const documented = new Set<string>();
    for (const name of readdirSync(join(engine, 'docs'), { recursive: true, encoding: 'utf8' })) {
        if (!name.endsWith('.md')) continue;
        for (const line of readFileSync(join(engine, 'docs', name), 'utf8').split('\n')) {
            const inline = [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
            for (const text of [line, ...inline]) {
                // ` =>` ends a line of an explanation; what precedes it is the filter.
                const filter = text.trim().replace(/ =>$/, '');
                // The line below that is the engine's own wording, not a query.
                if (/ date is (?:on|before|after|between)\b/.test(filter)) continue;
                if (/^[("[{]*(?:NOT [("[{]*)?(?:due|done|scheduled|starts|happens|created|cancelled) /.test(filter)) {
                    documented.add(filter);
                }
            }
        }
    }
    let understood = 0;
    const wronglyNoted: string[] = [];
    for (const line of documented) {
        const { error, dateNotes: notes } = await explainOnly([vault], line);
        if (error !== null) continue;
        understood++;
        for (const note of notes) wronglyNoted.push(`${note.instruction}: ${note.problem}`);
    }
    check(
        `no note on the date filters in the engine's documentation (${understood})`,
        understood > 50 && wronglyNoted.length === 0,
        wronglyNoted.join('\n') || `only ${understood} found`,
    );
}

console.log('\nReading without incident');
{
    const outcome = await ask('not done');
    check('no file was left unread', outcome.problems.length === 0, outcome.problems.join('\n'));
}

/**
 * The invariants check no expected results but properties that hold for any
 * vault. Here they run over the fixtures; the same check can be turned loose
 * on an arbitrarily large, unknown vault via
 * `node dist/cli.js --check <vault>`.
 */
console.log('\nInvariants');
for (const [name, dir] of [
    ['fixture vault', vault],
    ['vault with a global filter', vaultWithFilter],
] as const) {
    const report = await checkVault([dir]);
    check(
        `${name}: all invariants hold (${report.counts.listItems} list items)`,
        report.findings.length === 0,
        report.findings.map((f) => `${f.rule} ${f.path}:${f.line} — ${f.detail}`).join('\n'),
    );
    check(`${name}: something was checked at all`, report.counts.listItems > 0);
}
check('every invariant is described', Object.values(RULES).every((text) => text.length > 20));

console.log(failures === 0 ? '\nAll checks passed.\n' : `\n${failures} check(s) failed.\n`);
process.exit(failures === 0 ? 0 : 1);
