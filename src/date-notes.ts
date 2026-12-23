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
 * filters read differently") compares it with the engine and its docs.
 */
import * as chrono from 'chrono-node';

import { fieldCreators } from '../vendor/obsidian-tasks/src/Query/FilterParser';
import { BooleanDelimiters } from '../vendor/obsidian-tasks/src/Query/Filter/BooleanDelimiters';
import { BooleanField } from '../vendor/obsidian-tasks/src/Query/Filter/BooleanField';
import { BooleanPreprocessor } from '../vendor/obsidian-tasks/src/Query/Filter/BooleanPreprocessor';
import { DateField } from '../vendor/obsidian-tasks/src/Query/Filter/DateField';
import type { Query } from '../vendor/obsidian-tasks/src/Query/Query';

export interface DateNote {
    /** The filter as written — inside a boolean combination, only that part. */
    instruction: string;
    /** What the engine did not take into account, in words. */
    problem: string;
    /** How the engine reads the filter, in the words of its own explanation. */
    reading: string;
}

/** The notes for every date filter of a query, also inside boolean combinations. */
export function dateNotes(query: Query): DateNote[] {
    const notes = new Map<string, DateNote>();
    for (const filter of query.filters) collect(filter.instruction, notes);
    return [...notes.values()];
}

function collect(line: string, notes: Map<string, DateNote>): void {
    // The first field that accepts the line gets it, as in the engine's
    // `parseFilter()`: `description includes (due by friday)` is no date filter.
    const field = fieldCreators.map((create) => create()).find((each) => each.canCreateFilterForLine(line));

    if (field instanceof BooleanField) {
        const parts = BooleanPreprocessor.preprocessExpression(line, BooleanDelimiters.fromInstructionLine(line));
        for (const part of Object.values(parts.filters)) {
            if (part !== line) collect(part, notes);
        }
    } else if (field instanceof DateField) {
        // The engine's own expression, so that the keywords are always its own.
        const match = field['filterRegExp']().exec(line);
        const reading = field.createFilterOrErrorMessage(line).filter?.explanation.asString();
        if (!match || reading === undefined) return;

        const problem = problemWith(match[1], match[2]?.toLowerCase(), match[3]);
        if (problem) notes.set(line, { instruction: line, problem, reading: reading.replace(/\s+/g, ' ') });
    }
}

const unit = '(?:day|week|month|quarter|year)s?';
const month =
    '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|' +
    'sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

/** `next 7 days`, `within two weeks`, `past week` — not `in 7 days`, which is a day. */
const dayWindow = new RegExp(`^(?:within\\b.*|(?:this|next|last|past)\\b.*\\b${unit})$`, 'i');
/** The engine knows these as periods, but only in lower case and with one space. */
const relativePeriod = /^(?:this|next|last)\s+(?:week|month|quarter|year)$/i;
const monthName = new RegExp(`^${month}\\.?,?(?:\\s+\\d{4})?$`, 'i');

function problemWith(all: string, keyword: string | undefined, afterKeyword: string): string | null {
    const used = usedText(all, afterKeyword);
    if (!used) return null;

    // First, because in `from today to friday` the lost date is the news, not
    // the `from`.
    if (used.endIgnored) return 'only the first of the two dates is used';

    const ignored = ignoredWords(used, keyword);
    if (ignored.length > 0) return `${ignored.map((words) => `\`${words}\``).join(' and ')} is ignored`;

    // From here on: a period of which the engine takes a single day.
    if (used.isPeriod) return null;
    const [text] = used.texts;
    const onOneDay = keyword === undefined || keyword === 'on' || keyword === 'in';
    // Before the first day of a month is also before the month, and so on.
    const firstDayIsEnough = keyword === 'before' || keyword === 'on or after' || keyword === 'in or after';
    if (
        (onOneDay && dayWindow.test(text)) ||
        relativePeriod.test(text) ||
        (!firstDayIsEnough && monthName.test(text))
    ) {
        return `\`${text}\` is taken as a single day, not as a period`;
    }
    return null;
}

interface UsedText {
    /** The line without the field name, or also without the keyword. */
    source: string;
    /** The parts of `source` the dates come from: one, or two for a range. */
    texts: string[];
    /** Whether the engine takes the text as a period, with a first and a last day. */
    isPeriod: boolean;
    /** Whether the text names a second date that the engine does not look at. */
    endIgnored: boolean;
    /** Whether two dates are the same day or one after the other. */
    adjacent: boolean;
}

/** The steps of `DateField.createFilterOrErrorMessage()` and `DateParser.parseDateRange()`. */
function usedText(all: string, afterKeyword: string): UsedText | null {
    const period =
        /(last|this|next) (week|month|quarter|year)/.exec(afterKeyword) ??
        /^\s*[0-9]{4}(?:-Q[1-4]|-[0-9]{2}|-W[0-9]{2})?\s*$/.exec(afterKeyword);
    if (period) {
        return { source: afterKeyword, texts: [period[0]], isPeriod: true, endIgnored: false, adjacent: false };
    }

    let source = afterKeyword;
    let found = chrono.parse(source).slice(0, 2);
    if (found.length === 0) {
        source = all;
        found = chrono.parse(source).slice(0, 1);
    }
    if (found.length === 0) return null;

    const [first, second] = found;
    const days = second ? Math.abs(second.start.date().getTime() - first.start.date().getTime()) / 86_400_000 : 0;
    return {
        source,
        texts: found.map((result) => result.text),
        isPeriod: false,
        endIgnored: !second && Boolean(first.end),
        adjacent: Boolean(second) && days < 1.5,
    };
}

/** What is left of the line without the dates and without words that change nothing. */
function ignoredWords(used: UsedText, keyword: string | undefined): string[] {
    const rest: string[] = [];
    let from = 0;
    for (const text of used.texts) {
        const at = used.source.indexOf(text, from);
        rest.push(used.source.slice(from, at));
        from = at + text.length;
    }
    rest.push(used.source.slice(from));

    // Two dates without a keyword are the period between them, which is what
    // these words say. `or` says it only for neighbouring days: `monday or
    // friday` is not Monday to Friday.
    const harmless = ['the'];
    if (used.texts.length === 2 && (keyword === undefined || keyword === 'on' || keyword === 'in')) {
        harmless.push('between', 'from', 'and', 'to', 'until', 'till', 'through');
        if (used.adjacent) harmless.push('or');
    }
    return rest
        .map((words) => words.trim().replace(/\s+/g, ' '))
        .filter((words) =>
            words.split(' ').some((word) => /[^\s.,;:()\-–—]/.test(word) && !harmless.includes(word.toLowerCase())),
        );
}
