/**
 * Date filters the engine accepts but reads differently from how they are
 * written.
 *
 * The engine looks for a date in the line and does not mind what else is in
 * it: `due by friday` is due *on* Friday, `due within 7 days` is due on the
 * one day a week from now, `due 2026-12-01 to 2026-12-31` is due on the 1st.
 * There is no error, and the short answer looks like a complete one. To the
 * caller that is a filter silently dropped, only half a line at a time.
 *
 * The result stays what it is, because Obsidian shows the same. What is added
 * is a note that says how the line was read.
 *
 * Which part of the line the engine used is not something it tells, so
 * `usedText()` repeats the steps of the engine's `DateField` and `DateParser`.
 * That copy can go stale when the submodule moves. It can only cost a note or
 * add a wrong one, never change a result, and `tests/selftest.ts` ("Date
 * filters read differently") fails when one of those two files changes.
 */
import * as chrono from 'chrono-node';

import { fieldCreators } from '../vendor/obsidian-tasks/src/Query/FilterParser';
import { BooleanDelimiters } from '../vendor/obsidian-tasks/src/Query/Filter/BooleanDelimiters';
import { BooleanField } from '../vendor/obsidian-tasks/src/Query/Filter/BooleanField';
import { BooleanPreprocessor } from '../vendor/obsidian-tasks/src/Query/Filter/BooleanPreprocessor';
import { DateField } from '../vendor/obsidian-tasks/src/Query/Filter/DateField';
import type { Filter } from '../vendor/obsidian-tasks/src/Query/Filter/Filter';
import type { Query } from '../vendor/obsidian-tasks/src/Query/Query';

export interface DateNote {
    /** The filter as written — inside a boolean combination, only that part. */
    instruction: string;
    /** What the engine did not take into account, in words. */
    problem: string;
    /** How the engine reads the filter, in the words of its own explanation. */
    reading: string;
    /**
     * Whether the filter comes from the vault's global query. Then the caller
     * did not write it and cannot change it.
     */
    fromGlobalQuery: boolean;
    /** The line of the query that brought the filter in, if it was a preset or placeholder. */
    expandedFrom: string | null;
}

/**
 * The notes for every date filter of a query, also inside boolean combinations.
 *
 * @param query the query as it runs, with the vault's global query
 * @param own the same query without the global query
 */
export function dateNotes(query: Query, own: Query): DateNote[] {
    const notes = new Map<string, DateNote>();
    for (const filter of own.filters) collectSafely(filter, false, notes);
    const written = new Set(own.filters.map((filter) => filter.instruction));
    for (const filter of query.filters) {
        if (!written.has(filter.instruction)) collectSafely(filter, true, notes);
    }
    return [...notes.values()];
}

/** A failure in here must not take the result with it — nor pass for "nothing to note". */
function collectSafely(filter: Filter, fromGlobalQuery: boolean, notes: Map<string, DateNote>): void {
    const { anyContinuationLinesRemoved: line, anyPlaceholdersExpanded: expanded } = filter.statement;
    const origin = {
        fromGlobalQuery,
        // The engine numbers the lines of a placeholder that stands for several.
        expandedFrom: line === expanded ? null : line.replace(/: statement \d+ after expansion of placeholder$/, ''),
    };
    const add = (instruction: string, problem: string, reading: string) => {
        if (notes.has(instruction)) return;
        notes.set(instruction, { instruction, problem, reading: reading.replace(/\s+/g, ' '), ...origin });
    };
    try {
        collect(filter.instruction, add);
    } catch {
        add(
            filter.instruction,
            'this server could not check whether it is read as written',
            filter.explanation.asString(),
        );
    }
}

function collect(line: string, add: (instruction: string, problem: string, reading: string) => void): void {
    // The first field that accepts the line gets it, as in the engine's
    // `parseFilter()`: `description includes (due by friday)` is no date filter.
    const field = fieldCreators.map((create) => create()).find((each) => each.canCreateFilterForLine(line));

    if (field instanceof BooleanField) {
        const parts = BooleanPreprocessor.preprocessExpression(line, BooleanDelimiters.fromInstructionLine(line));
        for (const part of Object.values(parts.filters)) {
            if (part !== line) collect(part, add);
        }
    } else if (field instanceof DateField) {
        // Fixed instructions such as `due date is invalid` come first, as in the
        // engine. Both members are protected, and read here on purpose: a copy
        // of the engine's expressions would go stale without anybody noticing,
        // whereas a renamed member fails the type check.
        if (field['filterInstructions'].canCreateFilterForLine(line)) return;
        const match = field['filterRegExp']().exec(line);
        const reading = field.createFilterOrErrorMessage(line).filter?.explanation.asString();
        if (!match || reading === undefined) return;

        const problem = problemWith(match[1], match[2] ?? '', match[3]);
        if (problem) add(line, problem, reading);
    }
}

const unit = '(?:day|week|month|quarter|year|hour|hr|minute|min|second|sec)s?';
const month =
    '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|' +
    'sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** `next 7 days`, `within two weeks`, `last 24 hours` — not `in 7 days`, which is a day. */
const timeSpan = new RegExp(`^(?:(?:within|for)\\b.*|(?:this|next|last|past)\\b.*\\b${unit})$`, 'i');
/** The engine knows these as periods, but only in lower case and with one space. */
const relativePeriod = /^(?:this|next|last)\s+(?:week|month|quarter|year)$/i;
const monthName = new RegExp(`^${month}\\.?,?(?:\\s+\\d{4})?$`, 'i');

function problemWith(line: string, writtenKeyword: string, afterKeyword: string): string | null {
    const used = usedText(line, afterKeyword);
    if (!used) return null;

    const keyword = writtenKeyword.toLowerCase();
    const onOneDay = ['', 'on', 'in'].includes(keyword);

    const cut = cutWord(line, writtenKeyword, used);
    if (cut) return cut;
    // Before the ignored words: in `from today to friday` the lost date is the
    // news, not the `from`.
    if (used.endIgnored) {
        return used.parts.length === 1
            ? 'only the first of the two dates is used'
            : `only \`${used.parts[0].text}\` and the date after it are used`;
    }
    const ignored = ignoredWords(line, writtenKeyword, used, onOneDay);
    if (ignored.length > 0) {
        return `${ignored.map((words) => `\`${words}\``).join(' and ')} ${ignored.length > 1 ? 'are' : 'is'} ignored`;
    }
    // `2026-12-24 (Thursday)`: a weekday is a date of its own, in the current week.
    const second = used.parts[1]?.text;
    if (second?.startsWith('(') && used.days >= 0.5) return `\`${second}\` is taken as a second date`;

    // From here on: a period of which the engine takes a single day.
    if (used.isPeriod) return null;
    const [{ text }] = used.parts;
    // Before the first day of a month is also before the month, and so on.
    const firstDayIsEnough = ['before', 'on or after', 'in or after'].includes(keyword);
    if (
        (onOneDay && timeSpan.test(text)) ||
        relativePeriod.test(text) ||
        (!firstDayIsEnough && monthName.test(text))
    ) {
        return `\`${text}\` is taken as a single day, not as a period`;
    }
    return null;
}

/** A piece of the line, by its place in it. */
interface Part {
    start: number;
    text: string;
}

interface UsedText {
    /** Where the dates come from: one part, or two for a range. */
    parts: Part[];
    /** Whether the engine takes the text as a period, with a first and a last day. */
    isPeriod: boolean;
    /** Whether the text names a further date that the engine does not look at. */
    endIgnored: boolean;
    /** How many days lie between two dates; 0 if there is only one. */
    days: number;
}

/**
 * The steps of `DateField.createFilterOrErrorMessage()` and
 * `DateParser.parseDateRange()`.
 *
 * @param line the instruction without the field name
 * @param afterKeyword the end of `line`, without the keyword
 */
function usedText(line: string, afterKeyword: string): UsedText | null {
    let offset = line.length - afterKeyword.length;
    const period =
        /(last|this|next) (week|month|quarter|year)/.exec(afterKeyword) ??
        /^\s*[0-9]{4}(?:-Q[1-4]|-[0-9]{2}|-W[0-9]{2})?\s*$/.exec(afterKeyword);
    if (period) {
        return {
            parts: [{ start: offset + period.index, text: period[0] }],
            isPeriod: true,
            endIgnored: false,
            days: 0,
        };
    }

    let found = chrono.parse(afterKeyword).slice(0, 2);
    if (found.length === 0) {
        offset = 0;
        found = chrono.parse(line).slice(0, 1);
    }
    if (found.length === 0) return null;

    const [first, second] = found;
    return {
        parts: found.map((result) => ({ start: offset + result.index, text: result.text })),
        isPeriod: false,
        endIgnored: found.some((result) => Boolean(result.end)),
        days: second ? Math.abs(second.start.date().getTime() - first.start.date().getTime()) / 86_400_000 : 0,
    };
}

const letterOrDigit = /[\p{L}\p{N}]/u;

/**
 * A word of which the engine uses only a part: `weekend` in `this weekend`,
 * `only`, which starts with the keyword `on`, or the month in `2026-12 to
 * 2027-01`, of which it takes `12 to 2027-01`.
 */
function cutWord(line: string, writtenKeyword: string, used: UsedText): string | null {
    const parts = writtenKeyword ? [{ start: 0, text: writtenKeyword }, ...used.parts] : used.parts;
    const isUsed = (at: number) => parts.some(({ start, text }) => at >= start && at < start + text.length);

    for (const { 0: word, index } of line.matchAll(/\S+/g)) {
        const places = Array.from({ length: word.length }, (_, position) => index + position);
        const lost = places.some((at) => !isUsed(at) && letterOrDigit.test(line[at]));
        const part = parts.find(({ start, text }) => places.some((at) => at >= start && at < start + text.length));
        if (lost && part) {
            // Shown from the start of the used text, so that `this weekend` stays together.
            const from = Math.min(index, part.start);
            const to = Math.max(index + word.length, part.start + part.text.length);
            return `of \`${line.slice(from, to)}\`, only \`${part.text}\` is used`;
        }
    }
    return null;
}

/** What is left of the line without the dates and without words that change nothing. */
function ignoredWords(line: string, writtenKeyword: string, used: UsedText, onOneDay: boolean): string[] {
    const [first, second] = used.parts;
    const gap = (from: number, to: number) => line.slice(from, Math.max(from, to)).trim().replace(/\s+/g, ' ');
    const end = ({ start, text }: Part) => start + text.length;

    const before = gap(writtenKeyword.length, first.start);
    const between = second ? gap(end(first), second.start) : '';
    const after = gap(end(second ?? first), line.length);

    // Two dates without a keyword are the period between them. These words say
    // so, but only in their place: `until A B` is not from A to B. `and`, `or`
    // and a comma say it only after `between`, or for neighbouring days:
    // `monday and friday` is not Monday to Friday.
    const isRange = Boolean(second) && onOneDay;
    const saysBetween = isRange && /\bbetween\b/i.test(before);
    const beforeFirst = isRange ? ['the', 'between', 'from'] : ['the'];
    const inBetween = isRange ? ['the', 'to', 'until', 'till', 'through'] : ['the'];
    const lists = isRange && !saysBetween && used.days >= 1.5;
    if (isRange && !lists) inBetween.push('and', 'or');

    const gaps: [text: string, harmless: string[]][] = [
        [before, beforeFirst],
        [between, inBetween],
        [after, ['the']],
    ];
    const words = gaps
        .filter(([text, harmless]) =>
            text.split(' ').some((word) => {
                const bare = word.toLowerCase().replace(/^[\s.,;:()"'`\-–—]+|[\s.,;:()"'`\-–—]+$/g, '');
                return bare !== '' && !harmless.includes(bare);
            }),
        )
        .map(([text]) => text);
    if (words.length === 0 && lists && /^[,;]$/.test(between)) return [between];
    return words;
}
