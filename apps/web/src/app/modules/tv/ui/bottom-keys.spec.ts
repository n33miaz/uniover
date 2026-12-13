import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvAccess } from '../data/tv-access';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { BottomKeys, TV_VOLUME_DASHES } from './bottom-keys';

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

  const level = () => root.querySelector<HTMLElement>('.level[role="img"]')!;

  it('enters the new volume number from the side it moved to', () => {
    // The first reading just appears.
    expect(level().querySelector('strong')?.getAttribute('data-move')).toBeNull();
    store.state.set({ ...store.state()!, volume: 10 });
    fixture.detectChanges();

    store.state.set({ ...store.state()!, volume: 11 });
    fixture.detectChanges();
    expect(level().querySelector('strong')?.textContent?.trim()).toBe('11');
    expect(level().querySelector('strong')?.getAttribute('data-move')).toBe('up');

    store.state.set({ ...store.state()!, volume: 9 });
    fixture.detectChanges();
    expect(level().querySelector('strong')?.getAttribute('data-move')).toBe('down');
  });

  it('shows the dashes of the TV kind when this TV never had a reading', () => {
    TestBed.resetTestingModule();
    store = createFakeTvStore();
    store.tvs.set([makeTv('s', { kind: 'samsung' })]);
    store.state.set({ ...store.state()!, volume: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvAccess,
          useValue: { settings: signal(true), text: signal(false), control: signal(true) },
        },
        { provide: TV_VOLUME_DASHES, useValue: { byKind: { samsung: 1 }, fallback: 3 } },
      ],
    });
    fixture = TestBed.createComponent(BottomKeys);
    fixture.detectChanges();
    root = fixture.nativeElement;
    expect(level().querySelector('.unread')?.textContent?.trim()).toBe('–');
    expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');

    store.tvs.set([makeTv('x', { kind: null })]);
    fixture.detectChanges();
    expect(level().querySelector('.unread')?.textContent?.trim()).toBe('–––');
  });
});
