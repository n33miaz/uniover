import { TestBed } from '@angular/core/testing';
import type { UniOverTvCleanup } from '../../../core/native/native-plugins';
import { SessionState } from '../../../core/session/session-state';
import {
  CLEANED,
  type FakeTvPlugin,
  createFakeTvPlugin,
  nativeError,
} from '../data/transport/fake-tv-plugin';
import { autoCleanupStorageKey } from '../data/tv-auto-cleanup';
import { TvSelection } from '../data/tv-selection';
import { PhoneTvs, phoneTvsStorageKey } from '../data/transport/phone-tvs';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { CleanupSheet } from './cleanup-sheet';

function clickBackdrop(dialog: HTMLDialogElement): void {
  Object.defineProperty(dialog, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 10, top: 10, right: 300, bottom: 500 }),
  });
  dialog.dispatchEvent(
    Object.assign(new MouseEvent('pointerdown', { button: 0, clientX: 0, clientY: 0 }), {
      isPrimary: true,
    }),
  );
  dialog.dispatchEvent(new MouseEvent('click', { clientX: 0, clientY: 0 }));
}

describe('CleanupSheet', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<CleanupSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('button')];
  const named = (name: string) => buttons().find((b) => b.textContent?.trim() === name)!;

  beforeEach(async () => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    fixture = TestBed.createComponent(CleanupSheet);
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await fixture.whenStable();
    root = fixture.nativeElement;
  });

  it('opens as a modal sheet with the question and says only memory is freed while the TV switch is off', () => {
    const dialog = root.querySelector('dialog')!;
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(root.querySelector('h2')?.textContent).toBe('Limpar a TV?');
    expect(root.textContent).toContain(
      'Libera memória sem fechar nenhum app. A conexão com o controle continua.',
    );
    expect(root.textContent).not.toContain('fecha todos');
    expect(dialog.getAttribute('aria-labelledby')).toBe('cleanup-title');
    expect(dialog.getAttribute('aria-describedby')).toBe('cleanup-text');
  });

  it('says background apps are closed, never the one in front, when the TV switch is on', async () => {
    store.tvs.set([makeTv('sala', { allowBackgroundAppClosing: true })]);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(root.querySelector('#cleanup-text')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Fecha os apps em segundo plano e libera memória. O app que está passando agora continua aberto, e a conexão com o controle também.',
    );
    expect(root.textContent).not.toContain('fecha todos');
  });

  describe('the last cleanup', () => {
    const show = async (last: Parameters<typeof store.lastCleanup.set>[0]) => {
      store.lastCleanup.set(last);
      fixture.detectChanges();
      await fixture.whenStable();
    };
    const note = () => root.querySelector('.last')?.textContent?.trim();

    it('says nothing when there was none', () => {
      expect(root.querySelector('.last')).toBeNull();
    });

    it('says when the last one was done and how much memory it freed', async () => {
      await show({
        at: new Date('2026-10-27T16:05:00'),
        freedMb: 120,
        result: 'completed',
        reason: null,
      });
      expect(note()).toBe('Limpeza feita às 16:05, liberou 120 MB.');
      expect(root.querySelector('.last')?.getAttribute('role')).toBe('status');
    });

    it('leaves the megabytes out when almost nothing was freed', async () => {
      await show({
        at: new Date('2026-10-27T16:05:00'),
        freedMb: 0,
        result: 'completed',
        reason: null,
      });
      expect(note()).toBe('Limpeza feita às 16:05.');
    });

    it('says a skipped cleanup was skipped because the TV was in use, or why otherwise', async () => {
      await show({
        at: new Date('2026-10-27T16:05:00'),
        freedMb: null,
        result: 'skipped',
        reason: 'media-in-use',
      });
      expect(note()).toBe('Limpeza pulada: TV em uso.');
      await show({
        at: new Date('2026-10-27T16:05:00'),
        freedMb: null,
        result: 'skipped',
        reason: 'model-unconfirmed',
      });
      expect(note()).toBe('Limpeza pulada: modelo não confirmado.');
    });
  });

  it('has only Cancelar and Limpar (no close button)', () => {
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(['Cancelar', 'Limpar']);
  });

  it('Cancelar closes without asking for anything', () => {
    named('Cancelar').click();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(store.cleanup).not.toHaveBeenCalled();
  });

  it('Esc cancels the same way, and stops the browser from closing it twice', () => {
    const event = new Event('cancel', { cancelable: true });
    root.querySelector('dialog')!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(store.cleanup).not.toHaveBeenCalled();
  });

  it('a touch that begins and ends on the backdrop cancels the same way', () => {
    clickBackdrop(root.querySelector('dialog')!);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(store.cleanup).not.toHaveBeenCalled();
  });

  it('closes the dialog before notifying the page and returns focus to the opener', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const second = TestBed.createComponent(CleanupSheet);
    second.detectChanges();
    await second.whenStable();
    const dialog = (second.nativeElement as HTMLElement).querySelector('dialog')!;
    const secondClosed = vi.fn<() => void>();
    second.componentInstance.closed.subscribe(() => {
      expect(dialog.open).toBe(false);
      secondClosed();
    });

    clickBackdrop(dialog);

    expect(secondClosed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('Limpar starts the cleanup once and closes right away: the progress lives outside the sheet', () => {
    named('Limpar').click();
    expect(store.cleanup).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('does not start a second cleanup on a second tap while it leaves', () => {
    named('Limpar').click();
    named('Limpar').click();
    expect(store.cleanup).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('does not ask while a cleanup is already running', () => {
    store.cleaning.set(true);
    named('Limpar').click();
    expect(store.cleanup).not.toHaveBeenCalled();
  });

  it('keeps Limpar off without an agent, and Cancelar always works', async () => {
    store.canSend.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(named('Limpar').disabled).toBe(true);
    named('Limpar').click();
    expect(store.cleanup).not.toHaveBeenCalled();
    named('Cancelar').click();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  describe('by the phone', () => {
    let plugin: FakeTvPlugin;
    let sheet: HTMLElement;
    let left: ReturnType<typeof vi.fn<() => void>>;
    let opened: typeof fixture;

    const button = (name: string) =>
      [...sheet.querySelectorAll('button')].find((b) => b.textContent?.trim() === name);
    const status = () => sheet.querySelector('.outcome')?.textContent?.trim();
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      opened.detectChanges();
      await opened.whenStable();
    };

    const open = async (tvId: string, agentOnline: boolean, closing = false, lightToo = false) => {
      localStorage.setItem(
        phoneTvsStorageKey('1'),
        JSON.stringify({ n1: tvId.startsWith('phone:') ? null : tvId }),
      );
      plugin.has('n1');
      plugin.install();
      if (lightToo) {
        const { Capacitor } = window as unknown as {
          Capacitor: { Plugins: { UniOverTv: object } };
        };
        Object.assign(Capacitor.Plugins.UniOverTv, { cleanupLight: vi.fn() });
      }
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: '1@example.com',
        displayName: '1',
        role: 'owner',
      });
      await TestBed.inject(PhoneTvs).start();
      plugin.state('n1', { adb: 'granted' });
      store.tvs.set([makeTv(tvId, { allowBackgroundAppClosing: closing })]);
      TestBed.inject(TvSelection).setTvs(store.tvs()!);
      store.state.set({ ...store.state()!, agentOnline });
      opened = TestBed.createComponent(CleanupSheet);
      left = vi.fn<() => void>();
      opened.componentInstance.closed.subscribe(left);
      sheet = opened.nativeElement;
      await settle();
    };

    beforeEach(() => {
      localStorage.clear();
      plugin = createFakeTvPlugin();
    });

    afterEach(() => {
      plugin.remove();
      localStorage.clear();
    });

    it('cleans with the PC off, stays open and says how much memory came back', async () => {
      let finish: (report: UniOverTvCleanup) => void = () => undefined;
      plugin.cleanup.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      await open('casa', false);
      button('Limpar')!.click();
      await settle();
      expect(status()).toBe('Limpando…');
      expect(button('Limpar')?.disabled).toBe(true);
      expect(left).not.toHaveBeenCalled();
      finish(CLEANED);
      await settle();
      expect(status()).toBe('TV limpa. Liberou 380 MB.');
      expect(plugin.cleanup).toHaveBeenCalledExactlyOnceWith({ id: 'n1', closeApps: false });
      expect(store.cleanup).not.toHaveBeenCalled();
      button('Fechar')!.click();
      expect(left).toHaveBeenCalledTimes(1);
    });

    it('closes background apps only with the switch of the TV on', async () => {
      await open('casa', false, true);
      button('Limpar')!.click();
      expect(plugin.cleanup).toHaveBeenCalledExactlyOnceWith({ id: 'n1', closeApps: true });
      await settle();
    });

    it('leaves a TV of the account to the PC while it is on', async () => {
      await open('casa', true);
      button('Limpar')!.click();
      expect(store.cleanup).toHaveBeenCalledTimes(1);
      expect(plugin.cleanup).not.toHaveBeenCalled();
    });

    it('takes a TV only of this phone whatever the PC does', async () => {
      await open('phone:n1', true);
      button('Limpar')!.click();
      expect(plugin.cleanup).toHaveBeenCalledTimes(1);
      await settle();
    });

    it('says what did not work and lets the person try again', async () => {
      plugin.cleanup.mockRejectedValueOnce(nativeError('uncertain'));
      await open('casa', false);
      button('Limpar')!.click();
      await settle();
      expect(status()).toBe('A limpeza demorou. Confira a TV.');
      plugin.cleanup.mockResolvedValueOnce({ ...CLEANED, failedSteps: ['go-home'] });
      button('Limpar')!.click();
      await settle();
      expect(status()).toContain('algumas etapas não deram certo');
    });

    describe('the automatic cleaning', () => {
      const toggle = () => sheet.querySelector<HTMLInputElement>('input[role="switch"]');
      const key = autoCleanupStorageKey('1');

      it('is on, and the choice of the person stays on this phone', async () => {
        await open('phone:n1', false, false, true);
        expect(toggle()?.checked).toBe(true);
        expect(sheet.querySelector('.auto-last')).toBeNull();
        toggle()!.click();
        await settle();
        expect(toggle()?.checked).toBe(false);
        expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ off: true });
        expect(plugin.cleanup).not.toHaveBeenCalled();
      });

      it.each([
        [180, 'Última: 27/10 16:05, liberou 180 MB.'],
        [4, 'Última: 27/10 16:05.'],
      ])('says in one line when the last one ran (%s MB)', async (freedMb, line) => {
        const at = new Date(2026, 9, 27, 16, 5).getTime();
        localStorage.setItem(key, JSON.stringify({ tvs: { n1: { last: { at, freedMb } } } }));
        await open('phone:n1', false, false, true);
        expect(sheet.querySelector('.auto-last')?.textContent?.trim()).toBe(line);
      });

      it('is not offered for a TV with its PC on', async () => {
        await open('casa', true, false, true);
        expect(toggle()).toBeNull();
      });

      it('is not offered by an app without it', async () => {
        await open('phone:n1', false);
        expect(toggle()).toBeNull();
      });
    });
  });
});
