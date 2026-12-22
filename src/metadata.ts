/**
 * Markdown -> Obsidian's `CachedMetadata`.
 *
 * ==========================================================================
 *  The heart of the project
 * ==========================================================================
 *
 * The plugin does not build tasks line by line but out of the cache
 * structures Obsidian hands it, via `src/Obsidian/FileParser.ts`. Those hold
 * line numbers, parent/child relationships of list items, sections and
 * headings. Without them `show tree`, `is not blocked`, `id`/`dependsOn` and
 * `heading includes` do not work.
 *
 * Outside Obsidian that cache does not exist — so we build it here.
 * Afterwards the plugin's unmodified FileParser takes over again.
 *
 * This is also the place where lines are filtered out that Obsidian does
 * **not** count as list items: YAML frontmatter and code blocks. A
 * `- [ ] example` inside a code block is not a task.
 */
import { parse as parseYaml } from 'yaml';

/* Obsidian's cache types, as far as they are needed here. Deliberately
 * defined locally: at build time 'obsidian' is our shim and provides no
 * types. */

export interface Pos {
    line: number;
    col: number;
    offset: number;
}
export interface Loc {
    start: Pos;
    end: Pos;
}
export interface ListItemCache {
    position: Loc;
    /** Line number of the parent item; negative = root item (as Obsidian does it). */
    parent: number;
    /** The character between the square brackets. `undefined` = plain list item. */
    task?: string;
}
export interface SectionCache {
    position: Loc;
    type: string;
}
export interface HeadingCache {
    position: Loc;
    heading: string;
    level: number;
}
export interface TagCache {
    position: Loc;
    tag: string;
}
export interface LinkCache {
    position: Loc;
    link: string;
    original: string;
    displayText: string;
}
export interface CachedMetadata {
    listItems?: ListItemCache[];
    sections?: SectionCache[];
    headings?: HeadingCache[];
    tags?: TagCache[];
    links?: LinkCache[];
    frontmatter?: Record<string, unknown>;
    frontmatterPosition?: Loc;
    frontmatterLinks?: LinkCache[];
}

/** As in the plugin: indentation, list marker, then the checkbox. */
const LIST_ITEM = /^([\s\t>]*)([-*+]|[0-9]+[.)])(?:[ \t]+(.*))?$/u;
const CHECKBOX = /^\[(.)\]([ \t]|$)/u;
const HEADING = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
/**
 * The start of a fenced code block, after indentation and quote markers. The
 * text after backticks must not contain another backtick: a line such as
 * ```` ```code``` ```` is inline code, and taking it for a fence would swallow
 * every task below it.
 */
const FENCE = /^(`{3,}(?!.*`)|~{3,})/;
const FRONTMATTER_DELIMITER = /^---[ \t]*$/;
/** Obsidian comment `%%` and HTML comment, each as a block of its own. */
const COMMENT_OPEN = /^[ \t]*(%%|<!--)/;

/**
 * Hashtags. A `#` only counts at the start of a line or after a non-word
 * character, and the tag needs at least one non-numeric character —
 * otherwise `#1` and `https://x/#anchor` would be tags.
 */
const TAG = /(?<![\w#/])#([\p{L}\p{Emoji_Presentation}\d_/-]*[\p{L}_/-][\p{L}\p{Emoji_Presentation}\d_/-]*)/gu;
// Inside a character class `[` needs no backslash, and ESLint says so. It is
// kept anyway: these patterns are mostly brackets, and writing one of the pair
// escaped and the other not makes them harder to read, not easier.
/* eslint-disable no-useless-escape */
const WIKILINK = /\[\[([^\[\]|]*)(?:\|([^\[\]]*))?\]\]/g;
const MARKDOWN_LINK = /\[([^\[\]]*)\]\(([^()\s]+)\)/g;
/* eslint-enable no-useless-escape */

export function parseFileMetadata(content: string): CachedMetadata {
    const lines = content.split('\n');
    const offsets = lineOffsets(lines);

    const listItems: ListItemCache[] = [];
    const sections: SectionCache[] = [];
    const headings: HeadingCache[] = [];
    const tags: TagCache[] = [];
    const links: LinkCache[] = [];
    const frontmatterLinks: LinkCache[] = [];

    const at = (line: number, col: number): Pos => ({ line, col, offset: offsets[line] + col });
    const span = (startLine: number, endLine: number): Loc => ({
        start: at(startLine, 0),
        end: at(endLine, lines[endLine]?.length ?? 0),
    });

    let index = 0;
    let frontmatter: Record<string, unknown> | undefined;
    let frontmatterPosition: Loc | undefined;

    // --- Frontmatter: only valid if the file starts with it. ---
    if (lines.length > 1 && FRONTMATTER_DELIMITER.test(lines[0])) {
        const close = lines.findIndex((line, i) => i > 0 && FRONTMATTER_DELIMITER.test(line));
        if (close > 0) {
            frontmatter = readFrontmatter(lines.slice(1, close).join('\n'));
            frontmatterPosition = span(0, close);
            sections.push({ position: frontmatterPosition, type: 'yaml' });
            collectLinks(lines.slice(1, close).join('\n'), 1, at, frontmatterLinks);
            index = close + 1;
        }
    }

    // --- Body ---
    while (index < lines.length) {
        const line = lines[index];

        if (line.trim() === '') {
            index++;
            continue;
        }

        if (opensFence(line)) {
            const { quote, base } = splitLine(line);
            const end = endOfFence(lines, index, quote, base);
            sections.push({ position: span(index, end), type: quote > 0 ? 'blockquote' : 'code' });
            index = end + 1;
            continue;
        }

        // Both checked in Obsidian on 2026-12-22: a `- [ ]` in a formula or in
        // indented code is not a task there.
        const mathEnd = endOfMath(lines, index);
        if (mathEnd !== undefined) {
            sections.push({ position: span(index, mathEnd), type: 'math' });
            index = mathEnd + 1;
            continue;
        }
        // Right below a paragraph an indented line is no code block; what
        // Obsidian makes of a list item there has not been checked.
        const belowParagraph = index > 0 && lines[index - 1].trim() !== '' && sections.at(-1)?.type === 'paragraph';
        if (isIndentedCode(line) && !belowParagraph) {
            let end = index;
            for (let next = index + 1; next < lines.length; next++) {
                if (isIndentedCode(lines[next])) end = next;
                else if (lines[next].trim() !== '') break;
            }
            sections.push({ position: span(index, end), type: 'code' });
            index = end + 1;
            continue;
        }

        const comment = COMMENT_OPEN.exec(line);
        if (comment && !closesOnSameLine(line, comment[1])) {
            // A list item inside a comment block is no list item to Obsidian —
            // neither in %% … %% nor in <!-- … -->.
            //
            // For tags Obsidian differs, and demonstrably so (see the
            // comparison files comments_markdown_style and
            // comments_html_style): tags in `%% … %%` still end up in the
            // cache, tags in `<!-- … -->` do not. That inconsistency is
            // reproduced here, because the goal is "the way Obsidian does it",
            // not "the way it ought to be".
            const isObsidianComment = comment[1] === '%%';
            const closer = isObsidianComment ? '%%' : '-->';
            let end = index + 1;
            while (end < lines.length && !lines[end].includes(closer)) end++;
            end = Math.min(end, lines.length - 1);
            if (isObsidianComment) {
                for (let i = index; i <= end; i++) {
                    collectTags(lines[i], i, at, tags);
                    collectLinks(lines[i], i, at, links);
                }
            }
            sections.push({ position: span(index, end), type: 'comment' });
            index = end + 1;
            continue;
        }

        const heading = HEADING.exec(line);
        if (heading) {
            const position = span(index, index);
            headings.push({ position, heading: heading[2], level: heading[1].length });
            sections.push({ position, type: 'heading' });
            collectTags(line, index, at, tags);
            collectLinks(line, index, at, links);
            index++;
            continue;
        }

        if (LIST_ITEM.test(line)) {
            index = readListBlock(lines, index, at, span, sections, listItems, tags, links);
            continue;
        }

        // Everything else: a paragraph up to the next blank line or block
        // boundary.
        let end = index;
        while (
            end + 1 < lines.length &&
            lines[end + 1].trim() !== '' &&
            !HEADING.test(lines[end + 1]) &&
            !opensFence(lines[end + 1]) &&
            endOfMath(lines, end + 1) === undefined &&
            !LIST_ITEM.test(lines[end + 1]) &&
            !COMMENT_OPEN.test(lines[end + 1])
        ) {
            end++;
        }
        for (let i = index; i <= end; i++) {
            collectTags(lines[i], i, at, tags);
            collectLinks(lines[i], i, at, links);
        }
        sections.push({ position: span(index, end), type: 'paragraph' });
        index = end + 1;
    }

    return {
        listItems,
        sections,
        headings,
        tags,
        links,
        ...(frontmatter !== undefined ? { frontmatter, frontmatterPosition, frontmatterLinks } : {}),
    };
}

/** A line taken apart into its quote markers, its indentation and the rest. */
interface LineParts {
    /** How many `>` it starts with. */
    quote: number;
    /** Columns up to the text, quote markers included — comparable to `contentCol`. */
    indent: number;
    /** The column its indentation is measured from: 0, or right after the last `> `. */
    base: number;
    text: string;
}

/** Reads at most `maxQuote` quote markers; a further `>` belongs to the text. */
function splitLine(line: string, maxQuote = Infinity): LineParts {
    let quote = 0;
    let base = 0;
    let end = 0;
    for (; end < line.length; end++) {
        if (line[end] === '>') {
            if (quote === maxQuote) break;
            quote++;
            base = indentWidth(line.slice(0, end + 1)) + 1;
        } else if (line[end] !== ' ' && line[end] !== '\t') {
            break;
        }
    }
    return { quote, indent: indentWidth(line.slice(0, end)), base, text: line.slice(end) };
}

/** Does a code block start here, outside any list item? */
function opensFence(line: string): boolean {
    const { indent, base, text } = splitLine(line);
    return FENCE.test(text) && indent - base < 4;
}

/** Four columns or more, outside any list or quote: code without a fence. */
function isIndentedCode(line: string): boolean {
    const { quote, indent, text } = splitLine(line);
    return quote === 0 && indent >= 4 && text !== '';
}

/**
 * The last line of the formula (`$$ … $$` over several lines) that starts at
 * `start`, or `undefined` if none does. One that is never closed does not
 * count: it would hide every task below it.
 */
function endOfMath(lines: string[], start: number): number | undefined {
    const opening = /^ {0,3}\$\$(.*)$/.exec(lines[start]);
    if (!opening || opening[1].includes('$$')) return undefined;
    const end = lines.findIndex((line, index) => index > start && line.includes('$$'));
    return end === -1 ? undefined : end;
}

/**
 * The last line of the code block that starts at `start`.
 *
 * `quote` and `column` describe what the block is in: how many quote markers
 * deep, and the column where the content of its list item begins (or the
 * quote's, or 0). The block ends with its closing fence — or, if there is none,
 * where that quote or list item ends, and otherwise with the file.
 */
function endOfFence(lines: string[], start: number, quote: number, column: number): number {
    const opening = FENCE.exec(openingText(lines[start], quote));
    const marker = opening ? opening[1] : '```';
    for (let index = start + 1; index < lines.length; index++) {
        const line = splitLine(lines[index], quote);
        if (line.quote < quote) return index - 1;
        if (quote === 0 && line.text.trim() !== '' && line.indent < column) return index - 1;
        const closing = /^(`{3,}|~{3,})[ \t]*$/.exec(line.text);
        if (
            closing &&
            closing[1][0] === marker[0] &&
            closing[1].length >= marker.length &&
            line.indent - column < 4
        ) {
            return index;
        }
    }
    return lines.length - 1;
}

/** The text of an opening line; the fence may follow a list marker (`- ```js`). */
function openingText(line: string, quote: number): string {
    const { text } = splitLine(line, quote);
    return FENCE.test(text) ? text : text.replace(/^(?:(?:[-*+]|[0-9]+[.)])[ \t]+)+/, '');
}

/**
 * Reads one contiguous list block and works out the parent/child
 * relationships along the way.
 *
 * The parent is the nearest preceding list item with **strictly smaller**
 * indentation. If there is none, the item is a root; Obsidian then records a
 * negative number, and `FileParser` does not find it in its line table —
 * which is exactly what is meant.
 *
 * Returns the first line **after** the block.
 */
function readListBlock(
    lines: string[],
    start: number,
    at: (line: number, col: number) => Pos,
    span: (startLine: number, endLine: number) => Loc,
    sections: SectionCache[],
    listItems: ListItemCache[],
    tags: TagCache[],
    links: LinkCache[],
): number {
    // Per CommonMark an item is a child of the previous one if its indentation
    // reaches at least that item's **content column** — not already when it is
    // merely larger. `- [ ] a` has content column 2; an item indented by one
    // space is therefore a sibling, not a child.
    // `rootsChildren`: the item's child list began on the item's own line, and
    // Obsidian records the items of such a list as roots (see below).
    const stack: { contentCol: number; quote: number; line: number; rootsChildren?: boolean }[] = [];
    let index = start;
    let lastItemLine = start;

    /** The innermost list item whose content a line with these parts is in. */
    const itemAround = ({ quote, indent }: LineParts) =>
        stack.filter((item) => item.quote === quote && item.contentCol <= indent).at(-1);
    // Inside a quote an empty line is `>`, and a line belongs to an item if it
    // is indented as far as its content. `/^[ \t]/` cannot tell there.
    const isBlank = (line: string) => {
        const { quote, text } = splitLine(line);
        return text === '' && (quote === 0 || quote === stack.at(-1)?.quote);
    };
    const continuesItem = (line: string) => {
        const parts = splitLine(line);
        return /^[ \t]/.test(line) || (parts.quote > 0 && itemAround(parts) !== undefined);
    };

    while (index < lines.length) {
        const line = lines[index];

        if (isBlank(line)) {
            // A blank line only ends the block if nothing list-like follows.
            let next = index;
            while (next < lines.length && isBlank(lines[next])) next++;
            if (next >= lines.length) break;
            if (!LIST_ITEM.test(lines[next]) && !continuesItem(lines[next])) break;
            index = next;
            continue;
        }

        const match = LIST_ITEM.exec(line);
        if (!match) {
            const parts = splitLine(line);
            if (FENCE.test(parts.text)) {
                // A code block inside the item: what looks like a list item in
                // there is an example, not a task.
                const item = itemAround(parts);
                if (item && parts.indent - item.contentCol < 4) {
                    index = endOfFence(lines, index, item.quote, item.contentCol) + 1;
                    continue;
                }
                // Not indented far enough for the item: a block of its own,
                // which ends the list.
                if (opensFence(line)) break;
            }
            // An indented continuation line still belongs to the list item.
            if (continuesItem(line)) {
                collectTags(line, index, at, tags);
                collectLinks(line, index, at, links);
                index++;
                continue;
            }
            break;
        }

        const prefix = match[1];
        const indent = indentWidth(prefix);
        const quote = (prefix.match(/>/g) ?? []).length;
        const rest = match[3] ?? '';
        // Measure in the same unit as `indent`: a tab counts as four columns.
        // Otherwise, in a tab-indented list every item counts as a child of
        // the previous one and the tree turns into a staircase.
        const contentCol = indentWidth(line.slice(0, line.length - rest.length));

        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            if (top.quote === quote && top.contentCol <= indent) break;
            stack.pop();
        }

        const top = stack.length > 0 ? stack[stack.length - 1] : undefined;
        const parent = top && !top.rootsChildren ? top.line : -1 - index;

        const checkbox = CHECKBOX.exec(rest);
        const afterCheckbox = checkbox ? rest.slice(checkbox[0].length) : rest;
        const nested = /^([-*+]|[0-9]+[.)])[ \t]/.exec(afterCheckbox);
        stack.push({ contentCol, quote, line: index, rootsChildren: nested !== null && checkbox === null });

        listItems.push({
            position: span(index, index),
            parent,
            ...(checkbox ? { task: checkbox[1] } : {}),
        });

        if (nested) {
            const column = line.length - afterCheckbox.length;
            if (checkbox) {
                // Obsidian quirk (issue 3481): if the text after the checkbox
                // itself starts with a list marker, a second, embedded list
                // item appears on the same line, as a child.
                listItems.push({
                    position: { start: at(index, column), end: at(index, line.length) },
                    parent: index,
                });
            } else {
                // Obsidian quirk (issue 4081): without a checkbox in front,
                // `* * [ ] a` or `1. 1. [ ] a` opens a list on the item's own
                // line — and Obsidian records that list as a root, not as a
                // child. The inner item is the task, and any sibling that
                // follows it is a root as well; only a deeper child points
                // back to this line again.
                const innerRest = afterCheckbox.slice(nested[1].length).replace(/^[ \t]+/, '');
                const innerCheckbox = CHECKBOX.exec(innerRest);
                stack.push({
                    contentCol: indentWidth(line.slice(0, line.length - innerRest.length)),
                    quote,
                    line: index,
                });
                listItems.push({
                    position: { start: at(index, column), end: at(index, line.length) },
                    parent: -1 - index,
                    ...(innerCheckbox ? { task: innerCheckbox[1] } : {}),
                });
            }
        }

        collectTags(line, index, at, tags);
        collectLinks(line, index, at, links);
        lastItemLine = index;
        // `- ```js`: the item's own line opens the code block.
        index = !checkbox && FENCE.test(rest) ? endOfFence(lines, index, quote, contentCol) + 1 : index + 1;
    }

    sections.push({ position: span(start, lastItemLine), type: 'list' });
    return index;
}

/** A `%% comment %%` in the middle of a line does not open a comment block. */
function closesOnSameLine(line: string, opener: string): boolean {
    const closer = opener === '%%' ? '%%' : '-->';
    const start = line.indexOf(opener);
    return line.indexOf(closer, start + opener.length) !== -1;
}

/** Tabs count as four columns, as in the editor; `>` as one. */
function indentWidth(prefix: string): number {
    let width = 0;
    for (const character of prefix) {
        width += character === '\t' ? 4 : 1;
    }
    return width;
}

function lineOffsets(lines: string[]): number[] {
    const offsets: number[] = new Array(lines.length);
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
        offsets[i] = offset;
        offset += lines[i].length + 1; // +1 for the \n
    }
    return offsets;
}

function readFrontmatter(yaml: string): Record<string, unknown> | undefined {
    if (yaml.trim() === '') return {};
    try {
        const parsed = parseYaml(yaml);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        // Obsidian reports invalid YAML as an error and provides no
        // frontmatter. Same here: better none than a wrong one.
        return undefined;
    }
}

/**
 * Masks out link and code parts in which a `#` is not a tag:
 * `[[Note#Heading]]`, `[text](target#anchor)` and `` `code` ``. Replaced with
 * spaces so that the column numbers stay correct.
 */
function maskNonTagText(line: string): string {
    const blank = (match: string) => ' '.repeat(match.length);
    return line
        // A `<!-- … -->` in the middle of a line hides its tag from Obsidian;
        // a `%% … %%` in the same place does not. That, too, is measured, not
        // guessed.
        .replace(/<!--.*?-->/g, blank)
        .replace(/`[^`]*`/g, blank)
        .replace(WIKILINK, blank)
        .replace(MARKDOWN_LINK, blank);
}

function collectTags(line: string, lineNumber: number, at: (line: number, col: number) => Pos, into: TagCache[]) {
    if (!line.includes('#')) return;
    for (const match of maskNonTagText(line).matchAll(TAG)) {
        const column = match.index ?? 0;
        into.push({
            position: { start: at(lineNumber, column), end: at(lineNumber, column + match[0].length) },
            tag: '#' + match[1],
        });
    }
}

/** Obsidian tolerates broken percent signs in the target; decodeURI throws. */
function decodeUri(target: string): string {
    try {
        return decodeURI(target);
    } catch {
        return target;
    }
}

function collectLinks(text: string, firstLine: number, at: (line: number, col: number) => Pos, into: LinkCache[]) {
    text.split('\n').forEach((line, offsetLine) => {
        const lineNumber = firstLine + offsetLine;
        for (const match of line.matchAll(WIKILINK)) {
            const column = match.index ?? 0;
            into.push({
                position: { start: at(lineNumber, column), end: at(lineNumber, column + match[0].length) },
                link: match[1].trim(),
                original: match[0],
                displayText: (match[2] ?? match[1]).trim(),
            });
        }
        for (const match of line.matchAll(MARKDOWN_LINK)) {
            const column = match.index ?? 0;
            into.push({
                position: { start: at(lineNumber, column), end: at(lineNumber, column + match[0].length) },
                link: decodeUri(match[2]),
                original: match[0],
                displayText: match[1],
            });
        }
    });
}
