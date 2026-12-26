/**
 * The error the plan modules raise when the service's inputs are wrong: a typo in the plan file, a manuscript that
 * is not well-formed XML, a lyric file that is not there.
 *
 * These are mistakes a person can fix, so each problem is one sentence that says where it is and what is wrong. A
 * console can show `message` as it stands; anything else that escapes these modules is a bug in Seeker.
 */

import type { z } from 'zod';

/** A mistake in the inputs a person gave, worded so they can fix it. */
export class PlanError extends Error {
  /** Each problem on its own, for a console that lists them. */
  readonly problems: readonly string[];

  constructor(problems: string | readonly string[], options?: ErrorOptions) {
    const list = typeof problems === 'string' ? [problems] : [...problems];
    const [first = 'something is wrong with the plan'] = list;
    super(
      list.length <= 1
        ? first
        : `${list.length} problems:\n${list.map((problem) => `  - ${problem}`).join('\n')}`,
      options,
    );
    this.name = 'PlanError';
    this.problems = list.length === 0 ? [first] : list;
  }
}

/**
 * The same error with every problem prefixed by where it was found ("item 2: notes"). Anything that is not a
 * `PlanError` comes back untouched: a bug should keep its own stack, not be dressed up as a typo.
 */
export function inContext(context: string, error: unknown): unknown {
  if (!(error instanceof PlanError)) return error;
  return new PlanError(
    error.problems.map((problem) => `${context}: ${problem}`),
    { cause: error },
  );
}

/** How a format's validation problems are worded. */
export interface IssueWording {
  /** Names for list entries: `{ items: 'item' }` turns the path `items[1]` into "item 2". */
  nouns?: Readonly<Record<string, string>>;
  /** Every field name the format knows, to suggest the right one for a misspelt one. */
  fields?: readonly string[];
}

/**
 * Validation issues as sentences: where, then what. Lists are counted from 1, as a person reading the file counts
 * them, and an entry that has a `title` is quoted by it.
 */
export function describeIssues(
  issues: readonly z.core.$ZodIssue[],
  input: unknown,
  wording: IssueWording = {},
): string[] {
  return issues.map((issue) => {
    const where = describePath(issue.path, input, wording.nouns ?? {});
    const what = describeIssue(issue, valueAt(input, issue.path), wording.fields ?? []);
    return where ? `${where}: ${what}` : what;
  });
}

function describePath(
  path: readonly PropertyKey[],
  input: unknown,
  nouns: Readonly<Record<string, string>>,
): string {
  const parts: string[] = [];
  let value = input;
  for (let at = 0; at < path.length; at += 1) {
    const key = path[at]!;
    const next = path[at + 1];
    const noun = typeof key === 'string' ? nouns[key] : undefined;
    value = childOf(value, key);
    if (noun && typeof next === 'number') {
      value = childOf(value, next);
      const title = childOf(value, 'title');
      parts.push(
        typeof title === 'string' && title.trim()
          ? `${noun} ${next + 1} "${title.trim()}"`
          : `${noun} ${next + 1}`,
      );
      at += 1;
    } else {
      parts.push(typeof key === 'number' ? `entry ${key + 1}` : String(key));
    }
  }
  return parts.join(': ');
}

function describeIssue(issue: z.core.$ZodIssue, value: unknown, fields: readonly string[]): string {
  // Whatever the validator calls it (a wrong type, a value outside the list), an absent field is missing.
  if (value === undefined && issue.code !== 'unrecognized_keys' && issue.code !== 'custom')
    return 'is missing';
  switch (issue.code) {
    case 'invalid_type':
      return `must be ${EXPECTED[issue.expected] ?? issue.expected}, not ${kindOf(value)}`;
    case 'invalid_value':
      return `must be ${issue.values
        .map((option) => String(option))
        .join(', ')
        .replace(/, ([^,]*)$/, ' or $1')}, not ${show(value)}`;
    case 'unrecognized_keys':
      return issue.keys
        .map((key) => {
          const meant = closest(key, fields);
          return meant ? `unknown field "${key}" (did you mean "${meant}"?)` : `unknown field "${key}"`;
        })
        .join('; ');
    case 'too_small':
      return issue.origin === 'number' || issue.origin === 'int'
        ? `must be at least ${issue.minimum}`
        : 'must not be empty';
    default:
      return issue.message;
  }
}

const EXPECTED: Readonly<Record<string, string>> = {
  string: 'text',
  number: 'a number',
  int: 'a whole number',
  boolean: 'true or false',
  array: 'a list',
  object: 'a set of named fields',
};

function kindOf(value: unknown): string {
  if (value === null) return 'empty';
  if (Array.isArray(value)) return 'a list';
  if (typeof value === 'object') return 'a set of named fields';
  if (typeof value === 'string') return 'text';
  return `the ${typeof value} ${String(value)}`;
}

function show(value: unknown): string {
  return typeof value === 'string' ? `"${value}"` : kindOf(value);
}

function childOf(value: unknown, key: PropertyKey): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  return (value as Record<PropertyKey, unknown>)[key];
}

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce(childOf, input);
}

/** The known name a misspelt one most likely meant: at most two edits away, and not a different short word. */
function closest(word: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined;
  let bestDistance = Math.min(3, Math.ceil(word.length / 2));
  for (const candidate of candidates) {
    const distance = editDistance(word.toLowerCase(), candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      row.push(Math.min(substitution, (previous[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1));
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
}
