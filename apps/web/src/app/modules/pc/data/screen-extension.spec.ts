import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TimeoutError } from 'rxjs';
import { pcUrl } from '../../../core/direct/pc-http';
import { EXTEND_TIMEOUT_MS, ScreenExtension, extensionFailure } from './screen-extension';

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  return {
    extension: TestBed.inject(ScreenExtension),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('ScreenExtension', () => {
  afterEach(() => vi.useRealTimers());

  it('names the screen and its control channel, and gives the time in ms', async () => {
    const { extension, http } = setup();
    const extended = extension.extend('screen-1', 'control-1');
    const request = http.expectOne((sent) => sent.url === pcUrl('rtc/screen-1/extend'));
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ parentSessionId: 'control-1' });
    request.flush({ expiresInSeconds: 90 });
    await expect(extended).resolves.toBe(90_000);
  });

  it.each([null, {}, { expiresInSeconds: '90' }, { expiresInSeconds: 0 }])(
    'takes %j as a server that cannot extend',
    async (body) => {
      const { extension, http } = setup();
      const extended = extension.extend('screen-1', 'control-1');
      http.expectOne(() => true).flush(body);
      const error = await extended.catch((reason: unknown) => reason);
      expect(extensionFailure(error)).toBe('unsupported');
    },
  );

  it('a server that does not answer is asked again', async () => {
    vi.useFakeTimers();
    const { extension } = setup();
    const failed = extension.extend('screen-1', 'control-1').catch((reason: unknown) => reason);
    await vi.advanceTimersByTimeAsync(EXTEND_TIMEOUT_MS);
    const error = await failed;
    expect(error).toBeInstanceOf(TimeoutError);
    expect(extensionFailure(error)).toBe('retry');
  });

  it.each([
    [0, 'retry'],
    [401, 'retry'],
    [429, 'retry'],
    [502, 'retry'],
    [503, 'retry'],
    [504, 'retry'],
    [403, 'refused'],
    [400, 'unsupported'],
    [404, 'unsupported'],
    [405, 'unsupported'],
    [409, 'unsupported'],
    [410, 'unsupported'],
  ] as const)('status %s means %s', (status, meaning) => {
    expect(extensionFailure(new HttpErrorResponse({ status }))).toBe(meaning);
  });
});
