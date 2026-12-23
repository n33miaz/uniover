import { TestBed } from '@angular/core/testing';
import { TvAdbPermission } from '../data/tv-adb-permission';
import { TvApi } from '../data/tv-api';
import { TvNoticeBoard } from '../data/tv-notice-board';
import { TvStore } from '../data/tv-store';
import type { TvWakeHint } from '../data/tv-types';
import { FakeTvStore, HOT, createFakeTvStore } from '../tv-test-kit';
import { AdbPermissionNotice } from './adb-permission';
import { WakeNotice } from './wake-notice';

describe('WakeNotice', () => {
  let store: FakeTvStore;
  let permission: TvAdbPermission;
  let fixture: ReturnType<typeof TestBed.createComponent<WakeNotice>>;
  let root: HTMLElement;

  const notice = () => TestBed.inject(TvNoticeBoard).current();
  const panel = () => root.querySelector<HTMLElement>('app-tv-panel');
  const see = () => {
    notice()!.button!.run();
    fixture.detectChanges();
  };
  const ok = async () => {
    [...panel()!.querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.trim() === 'Ok')!
      .click();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const withHints = (wakeHints: readonly TvWakeHint[], agentOnline = true) => {
    store.state.set({ ...HOT, agentOnline, wakeHints });
    fixture.detectChanges();
  };

  beforeEach(() => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        {
          provide: TvApi,
          useValue: { refreshShortcuts: vi.fn(), rebindAdb: vi.fn(), state: vi.fn() },
        },
      ],
    });
    permission = TestBed.inject(TvAdbPermission);
    fixture = TestBed.createComponent(WakeNotice);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => fixture.destroy());

  it('draws nothing when the agent has nothing to warn about', () => {
    expect(notice()).toBeNull();
  });

  it('tells where to turn the Screenless service back on, in the panel that "Ver" opens', () => {
    withHints(['screenless_off']);
    expect(notice()?.label).toBe('Ajuste a TV');
    expect(notice()?.button?.text).toBe('Ver');
    expect(panel()).toBeNull();
    see();
    expect(panel()?.querySelector('.text')?.textContent).toBe(
      'Para ligar a TV pelo celular, ative nela: Configurações > Sistema > Energia > Screenless service.',
    );
  });

  it('suggests unplugging only when waking over the network failed, and that comes first', () => {
    withHints(['screenless_off', 'replug']);
    expect(notice()?.label).toBe('Use o Controle da TV');
    expect(notice()?.detail).toBe(
      'A TV não ligou pela rede. Ligue pelo controle; se não acender, tire da tomada e ligue de novo.',
    );
  });

  it('"Ok" hides the warning and the next one shows', async () => {
    withHints(['screenless_off', 'replug']);
    see();
    await ok();
    expect(panel()).toBeNull();
    expect(notice()?.label).toBe('Ajuste a TV');
    see();
    await ok();
    expect(notice()).toBeNull();
  });

  it('closing the panel without "Ok" keeps the warning', async () => {
    withHints(['replug']);
    see();
    panel()!.querySelector('dialog')!.dispatchEvent(new Event('close'));
    fixture.detectChanges();
    expect(panel()).toBeNull();
    expect(notice()?.label).toBe('Use o Controle da TV');
  });

  it('says nothing with the agent away (an old reading is not what the TV says now)', () => {
    withHints(['screenless_off'], false);
    expect(notice()).toBeNull();
  });

  it('gives way to the ADB permission, which uses the same line', () => {
    withHints(['screenless_off']);
    const sheet = TestBed.createComponent(AdbPermissionNotice);
    permission.denied();
    sheet.detectChanges();
    fixture.detectChanges();
    expect(notice()?.label).toBe('Aceite na TV');
    sheet.destroy();
    fixture.detectChanges();
    expect(notice()?.label).toBe('Ajuste a TV');
  });
});
