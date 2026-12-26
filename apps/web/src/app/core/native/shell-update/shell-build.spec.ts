import { TestBed } from '@angular/core/testing';
import { ShellBuild } from './shell-build';

describe('ShellBuild', () => {
  const create = (info?: () => Promise<{ build?: number }>) => {
    vi.stubGlobal('Capacitor', { Plugins: info ? { UniOverTv: { info } } : {} });
    return TestBed.inject(ShellBuild);
  };
  const answered = (shell: ShellBuild) =>
    vi.waitFor(() => expect(shell.installed()).not.toBeUndefined());

  afterEach(() => vi.unstubAllGlobals());

  it('knows nothing until the app answers', async () => {
    let answer!: (info: { build: number }) => void;
    const shell = create(() => new Promise((resolve) => (answer = resolve)));
    expect(shell.installed()).toBeUndefined();
    expect(shell.downloads()).toBe(false);
    answer({ build: 17 });
    await answered(shell);
    expect(shell.installed()).toBe(17);
    expect(shell.downloads()).toBe(true);
  });

  it('takes build zero as a told build', async () => {
    const shell = create(async () => ({ build: 0 }));
    await answered(shell);
    expect(shell.installed()).toBe(0);
    expect(shell.downloads()).toBe(true);
  });

  it.each<[string, (() => Promise<{ build?: number }>) | undefined]>([
    ['has no plugin', undefined],
    ['fails to answer', () => Promise.reject(new Error('no'))],
    ['answers without a build', async () => ({})],
  ])('has no build when the app %s', async (_name, info) => {
    const shell = create(info);
    await answered(shell);
    expect(shell.installed()).toBeNull();
    expect(shell.downloads()).toBe(false);
  });
});
