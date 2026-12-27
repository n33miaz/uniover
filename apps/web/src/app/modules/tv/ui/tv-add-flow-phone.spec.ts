import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../../core/session/session-state';
import {
  type FakeTvPlugin,
  createFakeTvPlugin,
  nativeError,
} from '../data/transport/fake-tv-plugin';
import { TvStore } from '../data/tv-store';
import { createFakeTvStore } from '../tv-test-kit';
import { TvAddFlow } from './tv-add-flow';

describe('TvAddFlow in the app', () => {
  let plugin: FakeTvPlugin;

  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  const setUp = async () => {
    localStorage.clear();
    plugin = createFakeTvPlugin();
    plugin.install();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TvStore, useValue: createFakeTvStore() },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'guest',
      permissions: ['module:tv', 'tv:control'],
    });
    const fixture = TestBed.createComponent(TvAddFlow);
    const root: HTMLElement = fixture.nativeElement;
    const settle = async () => {
      for (let i = 0; i < 40; i++) await Promise.resolve();
      fixture.detectChanges();
    };
    const start = async () => {
      fixture.detectChanges();
      await settle();
      TestBed.inject(HttpTestingController)
        .expectOne('/api/v1/tv/config/agent')
        .flush({ agents: [] });
      await settle();
    };
    return { root, settle, start };
  };

  it('shows a TV before the search ends, and a late one after it', async () => {
    const { root, settle, start } = await setUp();
    let answer!: (found: object) => void;
    plugin.discover.mockReturnValue(new Promise((done) => (answer = done)));
    await start();
    const names = () =>
      [...root.querySelectorAll('.card b')].map((name) => name.textContent?.trim());
    expect(root.textContent).toContain('Procurando TVs');
    const sala = { id: 'f2', family: 'android', name: 'Sala' };
    const [, tell] = plugin.addListener.mock.calls.find(([name]) => name === 'tvFound')!;
    tell(sala as never);
    await settle();
    expect(names()).toEqual(['Sala']);
    const card = root.querySelector('.card');
    answer({ tvs: [{ id: 'f1', family: 'samsung', name: 'Quarto' }, sala] });
    await settle();
    expect(names()).toEqual(['Sala', 'Quarto']);
    expect(root.querySelector('.card')).toBe(card);
  });

  it('says that a pasted code did not match, with the field empty for the right one', async () => {
    const { root, settle, start } = await setUp();
    const field = () => root.querySelector<HTMLInputElement>('#tv-add-code')!;
    const paste = async (code: string) => {
      field().value = code;
      field().dispatchEvent(new Event('input'));
      await settle();
    };
    await start();
    root.querySelector<HTMLButtonElement>('.card')!.click();
    await settle();
    expect(root.querySelector('[role="alert"]')).toBeNull();

    // The answer comes before the screen is drawn again.
    plugin.pairFinish.mockRejectedValueOnce(nativeError('code_mismatch'));
    await paste('000000');
    expect(field().value).toBe('');
    expect(root.querySelector('[role="alert"]')?.textContent?.trim()).toBe('O código não serviu');

    await paste('A3F09C');
    expect(root.textContent).toContain('TV conectada');
    expect(plugin.pairStart).toHaveBeenCalledTimes(1);
  });
});
