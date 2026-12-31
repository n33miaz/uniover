import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { LivreSleepTab } from './livre-sleep-tab';
import { TvLivreStore, LivreAction } from '../data/livre-store';
import { LivreSleepTime } from './livre-sleep-time';
import { DEFAULT_LIVRE_CONFIG } from '../data/livre-types';

interface StoreMock {
  canUse: () => boolean;
  busy: () => LivreAction | null;
  launcherExtras: () => boolean;
  quickSleep: () => boolean;
  dirty: () => boolean;
  draft: () => typeof DEFAULT_LIVRE_CONFIG | null;
  sleep: ReturnType<typeof vi.fn>;
  setSleepTime: ReturnType<typeof vi.fn>;
}

interface StoreSignals {
  setCanUse: (v: boolean) => void;
  setBusy: (v: LivreAction | null) => void;
  setLauncherExtras: (v: boolean) => void;
  setQuickSleep: (v: boolean) => void;
  setDirty: (v: boolean) => void;
  setDraft: (v: typeof DEFAULT_LIVRE_CONFIG | null) => void;
}

function criaStore(
  overrides: {
    canUse?: boolean;
    busy?: LivreAction | null;
    launcherExtras?: boolean;
    quickSleep?: boolean;
    dirty?: boolean;
    draftMaxMinutes?: number | null;
  } = {},
): StoreMock & StoreSignals {
  const {
    canUse = true,
    busy = null,
    launcherExtras = false,
    quickSleep = false,
    dirty = false,
    draftMaxMinutes = null,
  } = overrides;

  const _canUse = signal(canUse);
  const _busy = signal(busy);
  const _launcherExtras = signal(launcherExtras);
  const _quickSleep = signal(quickSleep);
  const _dirty = signal(dirty);
  const _draft = signal(
    draftMaxMinutes === null
      ? null
      : { ...DEFAULT_LIVRE_CONFIG, sleep: { maxMinutes: draftMaxMinutes } },
  );

  const sleep = vi.fn(async () => {
    _busy.set('sleep');
    try {
      await Promise.resolve();
      return true;
    } finally {
      _busy.set(null);
    }
  });

  const setSleepTime = vi.fn(async () => {
    _busy.set('sleep-time');
    try {
      await Promise.resolve();
      return true;
    } finally {
      _busy.set(null);
    }
  });

  const mock: StoreMock = {
    canUse: _canUse.asReadonly(),
    busy: _busy.asReadonly(),
    launcherExtras: _launcherExtras.asReadonly(),
    quickSleep: _quickSleep.asReadonly(),
    dirty: _dirty.asReadonly(),
    draft: _draft.asReadonly(),
    sleep,
    setSleepTime,
  };

  return {
    ...mock,
    setCanUse: (v: boolean) => _canUse.set(v),
    setBusy: (v: LivreAction | null) => _busy.set(v),
    setLauncherExtras: (v: boolean) => _launcherExtras.set(v),
    setQuickSleep: (v: boolean) => _quickSleep.set(v),
    setDirty: (v: boolean) => _dirty.set(v),
    setDraft: (v: typeof DEFAULT_LIVRE_CONFIG | null) => _draft.set(v),
  };
}

describe('LivreSleepTab', () => {
  let fixture: ComponentFixture<LivreSleepTab>;
  let store: StoreMock;

  function mount(loja: StoreMock): void {
    store = loja;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [LivreSleepTime],
      providers: [{ provide: TvLivreStore, useValue: loja as unknown as TvLivreStore }],
    });
    fixture = TestBed.createComponent(LivreSleepTab);
    fixture.detectChanges();
  }

  const tela = () => fixture.nativeElement as HTMLElement;
  const botao = () => tela().querySelector<HTMLButtonElement>('button.sleep')!;
  const iconeSpinner = () => botao().querySelector('.ui-spinner');
  const iconeSvg = () => botao().querySelector('svg');
  const dicas = () => Array.from(tela().querySelectorAll<HTMLParagraphElement>('.hint'));
  const secaoTempo = () => tela().querySelector('section.time');
  const componenteTempo = () =>
    fixture.debugElement.query((de) => de.componentInstance instanceof LivreSleepTime);

  async function settled() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('com a TV livre e sem envio em andamento (ocioso)', () => {
    beforeEach(() => mount(criaStore()));

    it('mostra o botão habilitado e sem estado de ocupado', () => {
      expect(botao().disabled).toBe(false);
      expect(botao().getAttribute('aria-busy')).toBe('false');
      expect(iconeSpinner()).toBeNull();
      expect(iconeSvg()).not.toBeNull();
    });

    it('diz que qualquer tecla do controle acorda a TV', () => {
      const textos = dicas().map((p) => p.textContent?.trim());
      expect(textos).toContain('Qualquer tecla do controle acorda a TV.');
    });

    it('inclui a seção de tempo com o componente LivreSleepTime', () => {
      expect(secaoTempo()).not.toBeNull();
      expect(componenteTempo()).not.toBeNull();
    });
  });

  describe('com o launcher nível 2 (launcherExtras)', () => {
    beforeEach(() => mount(criaStore({ launcherExtras: true })));

    it('mostra a dica estendida sobre volume e mídia', () => {
      const textos = dicas().map((p) => p.textContent?.trim());
      expect(textos).toContain('Qualquer tecla do controle acorda a TV, menos volume e mídia.');
    });
  });

  describe('quando não está ocioso (outra ação em andamento)', () => {
    beforeEach(() => mount(criaStore({ busy: 'apply' })));

    it('desliga o botão e ignora toques', async () => {
      expect(botao().disabled).toBe(true);
      botao().click();
      await settled();
      expect(store.sleep).not.toHaveBeenCalled();
    });
  });

  describe('enquanto o comando de dormir vai para a TV', () => {
    it('mostra o spinner e marca o botão como ocupado', async () => {
      const storeMock = criaStore();
      let solte!: (ok: boolean) => void;
      storeMock.sleep.mockImplementation(async () => {
        storeMock.setBusy('sleep');
        const ok = await new Promise<boolean>((resolve) => (solte = resolve));
        storeMock.setBusy(null);
        return ok;
      });

      mount(storeMock);
      botao().click();
      await settled();

      expect(botao().disabled).toBe(true);
      expect(botao().getAttribute('aria-busy')).toBe('true');
      expect(iconeSpinner()).not.toBeNull();
      expect(iconeSvg()).toBeNull();

      solte(true);
      await settled();

      expect(botao().disabled).toBe(false);
      expect(botao().getAttribute('aria-busy')).toBe('false');
      expect(iconeSpinner()).toBeNull();
      expect(iconeSvg()).not.toBeNull();
    });
  });

  describe('quando a TV não pode ser usada', () => {
    beforeEach(() => mount(criaStore({ canUse: false })));

    it('desliga o botão', () => {
      expect(botao().disabled).toBe(true);
    });
  });

  describe('disparo da ação de dormir', () => {
    it('chama store.sleep() ao clicar no botão', async () => {
      mount(criaStore());
      botao().click();
      await settled();
      expect(store.sleep).toHaveBeenCalledTimes(1);
    });

    it('não chama store.sleep() se o botão está desabilitado', async () => {
      mount(criaStore({ busy: 'refresh' }));
      botao().click();
      await settled();
      expect(store.sleep).not.toHaveBeenCalled();
    });
  });
});
