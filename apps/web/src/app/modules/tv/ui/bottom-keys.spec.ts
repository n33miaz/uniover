import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from '../data/tv-access';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { BottomKeys } from './bottom-keys';

describe('BottomKeys', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<BottomKeys>>;
  let root: HTMLElement;

  beforeEach(() => {
    store = createFakeTvStore();
    store.tvs.set([makeTv('a'), makeTv('b')]);
    store.state.set({ ...store.state()!, app: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(false), control: signal(true) },
        },
      ],
    });
    fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  const button = (label: string) =>
    root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  it('disables the settings gear when the remote cannot send', () => {
    expect(button('Configurações da TV').disabled).toBe(false);
    store.canSend.set(false);
    fixture.detectChanges();
    expect(button('Configurações da TV').disabled).toBe(true);
  });

  it('resets mute when the selected TV changes even if both report no app', async () => {
    button('Mudo').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Mudo').getAttribute('aria-pressed')).toBe('true');

    store.selectTv('b');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Mudo').getAttribute('aria-pressed')).toBe('false');
  });
});
