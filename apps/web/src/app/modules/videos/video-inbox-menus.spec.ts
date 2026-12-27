import { describe, expect, it } from 'vitest';
import { TRIAGE_DECISIONS } from './video-inbox.model';
import { decisionLabel, filterMenus, useOptions } from './video-inbox-menus';
import { DEFAULT_TRIAGE_FILTERS } from './video-triage';

describe('video inbox menus', () => {
  it('offers the default of every filter as its first option, in the menu order', () => {
    const menus = filterMenus();

    expect(menus.map(({ key }) => key)).toEqual(['decision', 'platform', 'use', 'sort']);
    for (const { key, options } of menus) {
      expect(options[0][0]).toBe(DEFAULT_TRIAGE_FILTERS[key]);
    }
  });

  it('labels every decision the same way in the decision filter', () => {
    const [decision] = filterMenus();

    expect(decision.options.slice(1)).toEqual(
      TRIAGE_DECISIONS.map((value) => [value, decisionLabel(value)]),
    );
  });

  it('names both uses', () => {
    expect(Object.keys(useOptions())).toEqual(['video', 'text']);
  });
});
