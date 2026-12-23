import { TestBed } from '@angular/core/testing';
import { NativeShell, readNativeShell } from './native-shell';

const WEBVIEW =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';

describe('readNativeShell', () => {
  it.each<[string, string, string | null]>([
    ['token at the end', `${WEBVIEW} UniOverApp/1.2.3`, '1.2.3'],
    ['extra tokens after it', `${WEBVIEW} UniOverApp/10.0.1 Extra/2`, '10.0.1'],
    ['no token', WEBVIEW, null],
    ['empty agent', '', null],
    ['no version', `${WEBVIEW} UniOverApp/`, null],
    ['incomplete version', `${WEBVIEW} UniOverApp/1.2`, null],
    ['trailing garbage', `${WEBVIEW} UniOverApp/1.2.3beta`, null],
    ['part of another name', `${WEBVIEW} NotUniOverApp/1.2.3`, null],
  ])('%s', (_name, userAgent, version) => {
    expect(readNativeShell(userAgent)).toEqual(version === null ? null : { version });
  });
});

describe('NativeShell', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each<[string, boolean, string | null]>([
    [`${WEBVIEW} UniOverApp/1.2.3`, true, '1.2.3'],
    [WEBVIEW, false, null],
  ])('reads the window user agent: %s', (userAgent, inShell, version) => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    const shell = TestBed.inject(NativeShell);
    expect(shell.isNativeShell).toBe(inShell);
    expect(shell.shellVersion).toBe(version);
  });
});
