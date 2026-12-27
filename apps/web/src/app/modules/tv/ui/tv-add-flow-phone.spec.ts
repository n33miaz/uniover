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

  it('says that a pasted code did not match, with the field empty for the right one', async () => {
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
    const field = () => root.querySelector<HTMLInputElement>('#tv-add-code')!;
    const paste = async (code: string) => {
      field().value = code;
      field().dispatchEvent(new Event('input'));
      await settle();
    };
    fixture.detectChanges();
    await settle();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/tv/config/agent')
      .flush({ agents: [] });
    await settle();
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
