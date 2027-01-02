import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  isTvNotSelected,
  openTvChoice,
  TV_CHOICE_PARAM,
  TV_CHOICE_RIGHT,
  tvElsewhereWords,
} from './tv-choice';

describe('TV_CHOICE_RIGHT', () => {
  it.each(['tv-1', 'tv-2', ''])('denies the choice by default for "%s"', async (tvId) => {
    const right = TestBed.inject(TV_CHOICE_RIGHT);

    await expect(right(tvId)).resolves.toBe(false);
  });
});

describe('isTvNotSelected', () => {
  const failure = (error: unknown) => new HttpErrorResponse({ status: 409, error });

  it('recognises the tv_not_selected agent error', () => {
    expect(isTvNotSelected(failure({ agentError: 'tv_not_selected' }))).toBe(true);
  });

  it.each([
    undefined,
    null,
    'tv_not_selected',
    new Error('tv_not_selected'),
    { error: { agentError: 'tv_not_selected' } },
  ])('ignores %o, which is not an HTTP failure', (error) => {
    expect(isTvNotSelected(error)).toBe(false);
  });

  it.each([null, 'tv_not_selected', {}, { agentError: 'another_error' }])(
    'ignores an HTTP failure with the body %o',
    (body) => {
      expect(isTvNotSelected(failure(body))).toBe(false);
    },
  );
});

describe('tvElsewhereWords', () => {
  it('has a title and a text for each kind of account', () => {
    const words = tvElsewhereWords();

    expect(words.title).not.toBe('');
    expect(words.choose).not.toBe('');
    expect(words.ask).not.toBe('');
  });
});

describe('openTvChoice', () => {
  it('opens the TV page asking to choose that TV again', () => {
    const navigate = vi.fn<Router['navigate']>().mockResolvedValue(true);

    openTvChoice({ navigate } as unknown as Router, 'tv-1');

    expect(navigate).toHaveBeenCalledExactlyOnceWith(['/tv'], {
      queryParams: { [TV_CHOICE_PARAM]: 'tv-1' },
    });
  });

  it('names the query parameter of the TV page', () => {
    expect(TV_CHOICE_PARAM).toBe('escolher');
  });
});
