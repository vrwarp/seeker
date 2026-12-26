import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { describeIssues, inContext, PlanError } from './errors.ts';

describe('PlanError', () => {
  it('reads as the problem itself when there is one', () => {
    const error = new PlanError('lyrics: no such file');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('PlanError');
    expect(error.message).toBe('lyrics: no such file');
    expect(error.problems).toEqual(['lyrics: no such file']);
  });

  it('lists the problems when there are several', () => {
    const error = new PlanError(['title: is missing', 'item 2: kind: is missing']);
    expect(error.message).toBe('2 problems:\n  - title: is missing\n  - item 2: kind: is missing');
    expect(error.problems).toHaveLength(2);
  });

  it('still says something when given no problem at all', () => {
    const error = new PlanError([]);
    expect(error.message).toBe('something is wrong with the plan');
    expect(error.problems).toEqual(['something is wrong with the plan']);
  });

  it('keeps the error that caused it', () => {
    const cause = new Error('ENOENT');
    expect(new PlanError('cannot read it', { cause }).cause).toBe(cause);
  });
});

describe('inContext', () => {
  it('prefixes every problem with where it was found', () => {
    const error = inContext('item 2 "Amazing Grace"', new PlanError(['notes: a', 'arrangement: b']));
    expect(error).toBeInstanceOf(PlanError);
    expect((error as PlanError).problems).toEqual([
      'item 2 "Amazing Grace": notes: a',
      'item 2 "Amazing Grace": arrangement: b',
    ]);
  });

  it('leaves any other error alone, so a bug keeps its own stack', () => {
    const bug = new TypeError('undefined is not a function');
    expect(inContext('plan.yaml', bug)).toBe(bug);
    expect(inContext('plan.yaml', 'a string')).toBe('a string');
  });
});

describe('describeIssues', () => {
  const Schema = z.strictObject({
    title: z.string(),
    items: z.array(
      z.strictObject({
        title: z.string().optional(),
        kind: z.enum(['song', 'sermon']),
        count: z.number().int().min(1).optional(),
        tags: z.array(z.string()).min(1).optional(),
      }),
    ),
  });
  const wording = { nouns: { items: 'item' }, fields: ['title', 'items', 'kind', 'count', 'tags'] };
  const problems = (input: unknown): string[] => {
    const result = Schema.safeParse(input);
    return result.success ? [] : describeIssues(result.error.issues, input, wording);
  };

  it('says nothing about valid input', () => {
    expect(problems({ title: 'T', items: [{ kind: 'song' }] })).toEqual([]);
  });

  it('calls an absent field missing', () => {
    expect(problems({ items: [] })).toEqual(['title: is missing']);
  });

  it('counts list entries from 1 and quotes the entry by its title', () => {
    expect(
      problems({ title: 'T', items: [{ kind: 'song' }, { title: 'Amazing Grace', kind: 'hymn' }] }),
    ).toEqual(['item 2 "Amazing Grace": kind: must be song or sermon, not "hymn"']);
    expect(problems({ title: 'T', items: [{}] })).toEqual(['item 1: kind: is missing']);
  });

  it('names the type it wanted and the type it got', () => {
    expect(problems({ title: 3, items: 'none' })).toEqual([
      'title: must be text, not the number 3',
      'items: must be a list, not text',
    ]);
    expect(problems({ title: ['a'], items: [{ kind: 'song', count: 1.5 }] })).toEqual([
      'title: must be text, not a list',
      'item 1: count: must be a whole number, not the number 1.5',
    ]);
    expect(problems({ title: null, items: [{ kind: 'song', count: {} }] })).toEqual([
      'title: must be text, not empty',
      'item 1: count: must be a number, not a set of named fields',
    ]);
  });

  it('words limits plainly', () => {
    expect(problems({ title: 'T', items: [{ kind: 'song', count: 0, tags: [] }] })).toEqual([
      'item 1: count: must be at least 1',
      'item 1: tags: must not be empty',
    ]);
  });

  it('points at an entry of a plain list by its position', () => {
    expect(problems({ title: 'T', items: [{ kind: 'song', tags: ['a', 7] }] })).toEqual([
      'item 1: tags: entry 2: must be text, not the number 7',
    ]);
  });

  it('suggests the field a misspelt one probably meant', () => {
    expect(problems({ title: 'T', itmes: [], items: [] })).toEqual([
      'unknown field "itmes" (did you mean "items"?)',
    ]);
    expect(problems({ title: 'T', items: [{ kind: 'song', Kind: 'song', colour: 'red' }] })).toEqual([
      'item 1: unknown field "Kind" (did you mean "kind"?); unknown field "colour"',
    ]);
  });

  it('falls back to the validator’s own words for anything else', () => {
    const Even = z.number().refine((value) => value % 2 === 0, { error: 'must be even' });
    const result = Even.safeParse(3);
    expect(result.success).toBe(false);
    if (!result.success) expect(describeIssues(result.error.issues, 3)).toEqual(['must be even']);
  });
});
