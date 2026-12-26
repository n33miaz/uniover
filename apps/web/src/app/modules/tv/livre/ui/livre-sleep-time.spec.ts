import { ComponentFixture, TestBed } from '@angular/core/testing';
import { computed, signal, WritableSignal } from '@angular/core';
import { LivreSleepTime, sleepTimeLabel } from './livre-sleep-time';
import { TvLivreStore } from '../data/livre-store';
import { SLEEP_MAX_MINUTES } from '../data/livre-types';

interface LivreStoreMock {
  canUse: () => boolean;
  busy: () => 'sleep-time' | null;
  quickSleep: () => boolean;
  dirty: () => boolean;
  draft: () => { sleep: { maxMinutes: number } } | null;
  setSleepTime: ReturnType<typeof vi.fn>;
}

interface SinaisStore {
  ocupar: (v: 'sleep-time' | null) => void;
  rascunho: WritableSignal<{ sleep: { maxMinutes: number } } | null>;
}

function criaStore(
  overrides: {
    canUse?: boolean;
    busy?: 'sleep-time' | null;
    quickSleep?: boolean;
    dirty?: boolean;
    draftMaxMinutes?: number | null;
  } = {},
): { mock: LivreStoreMock } & SinaisStore {
  const {
    canUse = true,
    busy = null,
    quickSleep = false,
    dirty = false,
    draftMaxMinutes = null,
  } = overrides;
  const _canUse = signal(canUse);
  const _busy = signal(busy);
  const _dirty = signal(dirty);
  const _draft = signal(
    draftMaxMinutes === null ? null : { sleep: { maxMinutes: draftMaxMinutes } },
  );
  const setSleepTime = vi.fn(async (minutes: number) => {
    _busy.set('sleep-time');
    try {
      await Promise.resolve();
      const value = Math.min(SLEEP_MAX_MINUTES, Math.max(0, Math.round(minutes) || 0));
      _draft.update((d: { sleep: { maxMinutes: number } } | null) =>
        d ? { ...d, sleep: { maxMinutes: value } } : { sleep: { maxMinutes: value } },
      );
      return true;
    } finally {
      _busy.set(null);
    }
  });
  const mock: LivreStoreMock = {
    canUse: _canUse.asReadonly(),
    busy: _busy.asReadonly(),
    quickSleep: computed(() => quickSleep),
    dirty: _dirty.asReadonly(),
    draft: _draft.asReadonly(),
    setSleepTime,
  };
  return { mock, ocupar: (v) => _busy.set(v), rascunho: _draft };
}

describe('LivreSleepTime', () => {
  let fixture: ComponentFixture<LivreSleepTime>;
  let store: LivreStoreMock;

  function mount(loja: LivreStoreMock): void {
    store = loja;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: TvLivreStore, useValue: loja as unknown as TvLivreStore }],
    });
    fixture = TestBed.createComponent(LivreSleepTime);
    fixture.detectChanges();
  }

  const tela = () => fixture.nativeElement as HTMLElement;
  const botoes = () => Array.from(tela().querySelectorAll<HTMLButtonElement>('.chip:not(.pencil)'));
  const chip = (rotulo: string) => botoes().find((b) => b.textContent?.trim().startsWith(rotulo))!;
  const lapiz = () => tela().querySelector<HTMLButtonElement>('.chip.pencil')!;
  const campo = () => tela().querySelector<HTMLInputElement>('input')!;
  const formulario = () => tela().querySelector<HTMLFormElement>('form')!;
  const estado = () => tela().querySelector<HTMLElement>('.status')!;

  async function settled() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('sleepTimeLabel', () => {
    it('diz "X min" abaixo de uma hora', () => {
      expect(sleepTimeLabel(0)).toBe('0 min');
      expect(sleepTimeLabel(30)).toBe('30 min');
      expect(sleepTimeLabel(59)).toBe('59 min');
    });

    it('diz "X h" quando é exato em horas', () => {
      expect(sleepTimeLabel(60)).toBe('1 h');
      expect(sleepTimeLabel(120)).toBe('2 h');
      expect(sleepTimeLabel(480)).toBe('8 h');
      expect(sleepTimeLabel(720)).toBe('12 h');
    });

    it('diz "X h Y min" quando sobram minutos', () => {
      expect(sleepTimeLabel(90)).toBe('1 h 30 min');
    });
  });

  describe('com a TV livre e sem envio em andamento', () => {
    beforeEach(() => mount(criaStore().mock));

    it('mostra os cinco tempos prontos mais o lápis, com Só Botão escolhido', () => {
      expect(botoes().map((b) => b.textContent?.trim())).toEqual([
        'Só Botão',
        '30 min',
        '1 h',
        '2 h',
        '8 h',
      ]);
      expect(lapiz()).not.toBeNull();
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
    });

    it('diz que a TV acorda só com um botão do controle', () => {
      expect(estado().textContent).toContain('Acorda só com um botão do controle.');
    });

    it('escolhe um tempo pronto, marca o chip e avisa o tempo', async () => {
      chip('30 min').click();
      await settled();
      expect(chip('30 min').getAttribute('aria-pressed')).toBe('true');
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('false');
      expect(store.setSleepTime).toHaveBeenCalledWith(30);
      expect(estado().textContent).toContain('Acorda sozinha em 30 min.');
    });

    it('tocar no já escolhido volta a Só Botão', async () => {
      chip('30 min').click();
      await settled();
      expect(chip('30 min').getAttribute('aria-pressed')).toBe('true');

      chip('30 min').click();
      await settled();
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
      expect(chip('30 min').getAttribute('aria-pressed')).toBe('false');
      expect(store.setSleepTime).toHaveBeenLastCalledWith(0);
    });

    it('tocar em Só Botão quando já está nele não envia nada', async () => {
      chip('Só Botão').click();
      await settled();
      expect(store.setSleepTime).not.toHaveBeenCalled();
    });
  });

  describe('quando não está ocioso (envio em andamento)', () => {
    beforeEach(() => mount(criaStore({ busy: 'sleep-time' }).mock));

    it('desliga os chips e ignora toques', async () => {
      expect(botoes().every((b) => b.disabled)).toBe(true);
      chip('30 min').click();
      await settled();
      expect(store.setSleepTime).not.toHaveBeenCalled();
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('enquanto o tempo está indo para a TV', () => {
    it('mostra o chip enviando e limpa quando o servidor responde', async () => {
      const { mock, ocupar } = criaStore();
      mount(mock);
      let solte!: (ok: boolean) => void;
      store.setSleepTime.mockImplementation(async () => {
        ocupar('sleep-time');
        const ok = await new Promise<boolean>((resolve) => (solte = resolve));
        ocupar(null);
        return ok;
      });

      chip('1 h').click();
      await settled();
      expect(chip('1 h').classList).toContain('sending');
      expect(estado().textContent).toContain('Enviando para a TV');

      solte(true);
      await settled();
      expect(chip('1 h').classList).not.toContain('sending');
    });
  });

  describe('com o sono rápido (launcher nível 2)', () => {
    it('só guarda o tempo, sem "Aplicar", e o selo diz que a TV já tem', async () => {
      mount(criaStore({ quickSleep: true }).mock);

      chip('1 h').click();
      await settled();

      expect(store.setSleepTime).toHaveBeenCalledWith(60);
      expect(chip('1 h').classList).toContain('applied');
      expect(estado().textContent).toContain('Vale: acorda sozinha em 1 h.');
    });
  });

  describe('lápis (digitar outro tempo)', () => {
    beforeEach(() => mount(criaStore({ draftMaxMinutes: 30 }).mock));

    it('abre o editor com o campo de número', async () => {
      expect(formulario()).toBeNull();
      lapiz().click();
      await settled();
      expect(formulario()).not.toBeNull();
      expect(campo()).not.toBeNull();
    });

    it('abre com o tempo atual selecionado, para o digitado entrar no lugar dele', async () => {
      const select = vi.spyOn(HTMLInputElement.prototype, 'select');
      lapiz().click();
      await settled();
      expect(select.mock.contexts).toEqual([campo()]);
      select.mockRestore();
    });

    it('clampa o digitado entre 0 e 720', async () => {
      lapiz().click();
      await settled();
      campo().value = '9999';
      formulario().dispatchEvent(new Event('submit', { cancelable: true }));
      await settled();
      expect(chip('12 h').getAttribute('aria-pressed')).toBe('true');
      expect(store.setSleepTime).toHaveBeenCalledWith(SLEEP_MAX_MINUTES);
      expect(formulario()).toBeNull();
    });

    it('vazio vira 0', async () => {
      lapiz().click();
      await settled();
      campo().value = '';
      formulario().dispatchEvent(new Event('submit', { cancelable: true }));
      await settled();
      expect(chip('Só Botão').getAttribute('aria-pressed')).toBe('true');
      expect(store.setSleepTime).toHaveBeenCalledWith(0);
    });

    it('número válido dentro do intervalo é enviado sem alterar', async () => {
      lapiz().click();
      await settled();
      campo().value = '45';
      formulario().dispatchEvent(new Event('submit', { cancelable: true }));
      await settled();
      expect(chip('45 min').getAttribute('aria-pressed')).toBe('true');
      expect(store.setSleepTime).toHaveBeenCalledWith(45);
      expect(formulario()).toBeNull();
    });

    it('a dica diz o que o campo aceita: de 1 a 720, de um em um', async () => {
      lapiz().click();
      await settled();
      expect(tela().querySelector('.hint')?.textContent?.trim()).toBe(
        'De 1 a 720 minutos. Zero deixa sem limite.',
      );
      campo().value = '3';
      expect(campo().checkValidity()).toBe(true);
      formulario().dispatchEvent(new Event('submit', { cancelable: true }));
      await settled();
      expect(store.setSleepTime).toHaveBeenCalledWith(3);
    });

    it('fecha com Escape e mantém o tempo', async () => {
      lapiz().click();
      await settled();
      formulario().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settled();
      expect(formulario()).toBeNull();
      expect(chip('30 min').getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('pulso do toque', () => {
    it('marca o chip tocado e apaga o pulso depois de 600 ms', () => {
      vi.useFakeTimers();
      try {
        mount(criaStore().mock);
        chip('30 min').click();
        fixture.detectChanges();
        expect(chip('30 min').classList).toContain('go');

        vi.advanceTimersByTime(600);
        fixture.detectChanges();
        expect(chip('30 min').classList).not.toContain('go');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
