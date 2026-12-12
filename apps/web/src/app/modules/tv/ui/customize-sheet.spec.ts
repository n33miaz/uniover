import { TestBed } from '@angular/core/testing';
import { INSTALL_ENV, InstallHintService } from '../../../core/pwa/install-hint.service';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { makeTv } from '../tv-test-kit';
import { CustomizeSheet } from './customize-sheet';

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

describe('CustomizeSheet', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<CustomizeSheet>>;
  let root: HTMLElement;
  let closed: ReturnType<typeof vi.fn<() => void>>;

  const prefs = () => TestBed.inject(TvPrefs);
  const field = () => root.querySelector<HTMLInputElement>('#tv-custom-name')!;
  const button = (name: string) =>
    [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === name,
    )!;
  const choices = (group: string) => [
    ...root.querySelectorAll<HTMLButtonElement>(`[aria-labelledby="${group}"] .choice`),
  ];
  const pressed = (group: string) =>
    choices(group)
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.textContent?.trim());
  const speed = () => root.querySelector<HTMLInputElement>('#tv-custom-speed')!;
  const slide = (level: number) => {
    speed().value = String(level);
    speed().dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };
  const toggle = (id: string) =>
    root.querySelector<HTMLInputElement>(`input[aria-labelledby="${id}"]`)!;
  /** Liga as duas páginas do palco, que nascem desligadas (a página inicial e a sensibilidade dependem delas). */
  const enableStagePages = () => {
    prefs().set({ showNumbers: true, showTouchpad: true });
    fixture.detectChanges();
  };
  const type = (text: string) => {
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  };

  const open = async () => {
    fixture = TestBed.createComponent(CustomizeSheet);
    closed = vi.fn<() => void>();
    fixture.componentInstance.closed.subscribe(closed);
    fixture.detectChanges();
    await fixture.whenStable();
    root = fixture.nativeElement;
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    prefs().reset();
    localStorage.clear();
  });

  describe('as it opens', () => {
    beforeEach(open);

    it('is a modal sheet titled Personalizar', () => {
      const dialog = root.querySelector('dialog')!;
      expect(dialog.hasAttribute('open')).toBe(true);
      expect(root.querySelector('h2')?.textContent).toBe('Personalizar');
      expect(dialog.getAttribute('aria-labelledby')).toBe('tv-custom-title');
    });

    it('starts the focus on Concluir, so the keyboard of the phone does not open by itself', () => {
      expect(button('Concluir').hasAttribute('autofocus')).toBe(true);
      expect(button('Concluir').getAttribute('type')).toBe('button');
    });

    it('has a labelled name field limited to 20 characters, with "TV" as the hint', () => {
      expect(root.querySelector('label[for="tv-custom-name"]')?.textContent?.trim()).toBe(
        'Nome da TV',
      );
      expect(field().getAttribute('maxlength')).toBe('20');
      expect(field().placeholder).toBe('TV');
      expect(field().value).toBe('');
      const hint = root.querySelector(`#${field().getAttribute('aria-describedby')}`);
      expect(hint?.textContent).toContain('deixe vazio');
      expect(field().type).toBe('text');
    });

    it('shows the defaults: comfortable, pills on the sides, media and channel on, vibration on, number pad and touchpad off', () => {
      expect(pressed('tv-custom-size-label')).toEqual(['Confortável']);
      expect(pressed('tv-custom-layout-label')).toEqual(['Nas laterais']);
      expect(toggle('tv-custom-media').checked).toBe(true);
      expect(toggle('tv-custom-channel').checked).toBe(true);
      expect(toggle('tv-custom-vibration').checked).toBe(true);
      expect(toggle('tv-custom-numbers').checked).toBe(false);
      expect(toggle('tv-custom-touchpad').checked).toBe(false);
      // Só as direções: não há página inicial a escolher nem touchpad a ajustar.
      expect(root.querySelector('#tv-custom-page-label')).toBeNull();
      expect(root.querySelector('#tv-custom-speed')).toBeNull();
    });

    it('with the stage pages on, starts on the last used page at the normal speed', () => {
      enableStagePages();
      expect(pressed('tv-custom-page-label')).toEqual(['Última usada']);
      expect(speed().value).toBe('4');
      expect(speed().getAttribute('aria-valuetext')).toContain('o normal');
    });

    it('offers every option, each one a button of at least the tap size (44 px by CSS) with its own state', () => {
      enableStagePages();
      expect(choices('tv-custom-size-label').map((b) => b.textContent?.trim())).toEqual([
        'Compacto',
        'Confortável',
        'Grande',
      ]);
      expect(choices('tv-custom-layout-label').map((b) => b.textContent?.trim())).toEqual([
        'Nas laterais',
        'Em fileira, acima',
      ]);
      expect(choices('tv-custom-page-label').map((b) => b.textContent?.trim())).toEqual([
        'Direções',
        'Números',
        'Touchpad',
        'Última usada',
      ]);
      // A sensibilidade é um controle deslizante de sete níveis (o 4 é o de sempre), não três botões.
      expect(speed().type).toBe('range');
      expect([speed().min, speed().max, speed().step]).toEqual(['1', '7', '1']);
      expect(root.querySelector('.speed-scale')!.textContent).toContain('Lenta');
      expect(root.querySelector('.speed-scale')!.textContent).toContain('Rápida');
      for (const choice of root.querySelectorAll('.choice')) {
        expect(choice.getAttribute('type')).toBe('button');
        expect(['true', 'false']).toContain(choice.getAttribute('aria-pressed'));
      }
    });

    it('names every switch by its title and describes it by its sub-line', () => {
      for (const id of [
        'tv-custom-media',
        'tv-custom-channel',
        'tv-custom-vibration',
        'tv-custom-numbers',
        'tv-custom-touchpad',
      ]) {
        const input = toggle(id);
        expect(input.getAttribute('role')).toBe('switch');
        expect(root.querySelector(`#${id}`)?.textContent?.trim()).toBeTruthy();
        const description = root.querySelector(`#${input.getAttribute('aria-describedby')}`);
        expect(description?.textContent?.trim()).toBeTruthy();
      }
    });

    it('has no way to close other than Concluir and Esc, and Restaurar starts off while nothing changed', () => {
      expect(
        [...root.querySelectorAll('button')]
          .map((b) => b.textContent?.trim())
          .filter((text) => ['Concluir', 'Restaurar padrão'].includes(text ?? '')),
      ).toEqual(['Restaurar padrão', 'Concluir']);
      expect(button('Restaurar padrão').disabled).toBe(true);
    });
  });

  describe('extra buttons', () => {
    const chips = () => [...root.querySelectorAll<HTMLButtonElement>('.chips .chip')];
    const on = () =>
      chips()
        .filter((chip) => chip.getAttribute('aria-pressed') === 'true')
        .map((chip) => chip.textContent?.trim());
    const useSamsung = () =>
      TestBed.inject(TvSelection).setTvs([
        makeTv('tv', {
          isDefault: true,
          kind: 'samsung',
          capabilities: [
            'tv.remote',
            'tv.kind.samsung',
            'tv.key.v3',
            ...['INPUT', 'GUIDE', 'INFO', 'RED'].map((key) => `tv.key.${key}`),
          ],
        }),
      ]);
    beforeEach(async () => {
      useSamsung();
      await open();
    });

    it('lists only the keys the TV declares, none on by default: the six-key grid is already full', () => {
      expect(chips().map((chip) => chip.textContent?.trim())).toEqual([
        'Entradas',
        'Guia',
        'Informações',
        'Vermelho',
      ]);
      expect(on()).toEqual([]);
      expect(root.querySelector('#tv-custom-extras-label')?.textContent?.trim()).toBe(
        'Botões extras',
      );
    });

    it('chooses a key, keeps the choice on the device and shows it as a choice, not as filler', () => {
      chips()[1]!.click();
      fixture.detectChanges();
      expect(prefs().extraKeys()).toEqual(['GUIDE']);
      expect(prefs().customized()).toBe(true);
      // A escolha abre uma fileira; as mais importantes da TV a fecham, marcadas como preenchimento.
      expect(on()).toEqual(['Entradas', 'Guia', 'Informações']);
      expect(chips()[1]!.classList.contains('auto')).toBe(false);
      expect(chips()[0]!.classList.contains('auto')).toBe(true);
    });

    it('takes a choice back with a second tap, and with Restaurar padrão brings the automatic one back', () => {
      chips()[1]!.click();
      fixture.detectChanges();
      chips()[1]!.click();
      fixture.detectChanges();
      expect(prefs().extraKeys()).toBeNull();
      chips()[2]!.click();
      fixture.detectChanges();
      button('Restaurar padrão').click();
      fixture.detectChanges();
      expect(prefs().extraKeys()).toBeNull();
      expect(on()).toEqual([]);
    });

    it('turns off a key the grid could not complete, instead of choosing it in vain', () => {
      // Uma TV que só tem o vermelho (e a Fonte): uma escolha abriria uma fileira que ninguém fecha.
      TestBed.inject(TvSelection).setTvs([
        makeTv('tv', {
          isDefault: true,
          kind: 'samsung',
          capabilities: ['tv.remote', 'tv.kind.samsung', 'tv.key.v3', 'tv.key.RED'],
        }),
      ]);
      fixture.detectChanges();
      expect(chips().length).toBeGreaterThan(0);
      expect(chips().every((chip) => chip.disabled)).toBe(true);
    });
  });

  describe('changing a choice', () => {
    beforeEach(open);

    it('takes the name as it is typed, at once, and keeps it on the device', () => {
      type('Sala');
      expect(prefs().title()).toBe('Sala');
      expect(prefs().title()).toBe('Sala');
    });

    it('does not eat the space typed after a word: the field keeps what was typed', () => {
      type('TV ');
      expect(field().value).toBe('TV ');
      expect(prefs().name()).toBe('TV');
      type('TV da');
      expect(prefs().name()).toBe('TV da');
    });

    it('applies the size, the page and the speed, marking only the chosen one', () => {
      enableStagePages();
      choices('tv-custom-size-label')[2].click();
      fixture.detectChanges();
      expect(prefs().buttonSize()).toBe('large');
      expect(pressed('tv-custom-size-label')).toEqual(['Grande']);

      choices('tv-custom-page-label')[1].click();
      slide(5);
      expect(prefs().startPage()).toBe('numbers');
      expect(prefs().padSpeed()).toBe('fast');
      expect(pressed('tv-custom-page-label')).toEqual(['Números']);
      expect(speed().getAttribute('aria-valuetext')).toBe('Nível 5 de 7');
    });

    it('walks the seven speeds from the slowest to the fastest, the middle three being the ones that always existed', () => {
      enableStagePages();
      const seen: string[] = [];
      for (let level = 1; level <= 7; level++) {
        slide(level);
        seen.push(prefs().padSpeed());
      }
      expect(seen).toEqual(['slowest', 'slower', 'slow', 'normal', 'fast', 'faster', 'fastest']);
      slide(99);
      expect(prefs().padSpeed()).toBe('fastest');
      slide(-3);
      expect(prefs().padSpeed()).toBe('slowest');
    });

    it('has the layout of the volume and channel buttons right after the size, with its own label', () => {
      const label = root.querySelector('#tv-custom-layout-label')!;
      expect(label.textContent?.trim()).toBe('Disposição dos botões de volume e canal');
      const sizeBlock = root.querySelector('#tv-custom-size-label')!.closest('.block')!;
      expect(sizeBlock.nextElementSibling).toBe(label.closest('.block'));
      expect(
        root.querySelector('[aria-labelledby="tv-custom-layout-label"]')!.getAttribute('role'),
      ).toBe('group');
    });

    it('applies the layout at once, marking only the chosen one, and goes back', () => {
      choices('tv-custom-layout-label')[1].click();
      fixture.detectChanges();
      expect(prefs().pillLayout()).toBe('row');
      expect(pressed('tv-custom-layout-label')).toEqual(['Em fileira, acima']);
      expect(prefs().pillLayout()).toBe('row');
      expect(button('Restaurar padrão').disabled).toBe(false);

      choices('tv-custom-layout-label')[0].click();
      fixture.detectChanges();
      expect(prefs().pillLayout()).toBe('sides');
      expect(pressed('tv-custom-layout-label')).toEqual(['Nas laterais']);
    });

    it('keeps the layout when the size changes, and the size when the layout changes', () => {
      choices('tv-custom-layout-label')[1].click();
      choices('tv-custom-size-label')[2].click();
      fixture.detectChanges();
      expect(prefs().pillLayout()).toBe('row');
      expect(prefs().buttonSize()).toBe('large');
      choices('tv-custom-layout-label')[0].click();
      fixture.detectChanges();
      expect(prefs().buttonSize()).toBe('large');
    });

    it('turns the media keys, the channel and the vibration off and on', () => {
      for (const [id, read] of [
        ['tv-custom-media', () => prefs().showMedia()],
        ['tv-custom-channel', () => prefs().showChannel()],
        ['tv-custom-vibration', () => prefs().vibration()],
      ] as const) {
        const input = toggle(id);
        input.checked = false;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        expect(read(), `${id} off`).toBe(false);
        input.checked = true;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        expect(read(), `${id} on`).toBe(true);
      }
    });

    it('turns the number pad and the touchpad pages on, offering only the enabled pages as start page', () => {
      const numbers = toggle('tv-custom-numbers');
      expect(numbers.closest('[role="group"]')?.getAttribute('aria-labelledby')).toBe(
        'tv-custom-stage-label',
      );
      numbers.checked = true;
      numbers.dispatchEvent(new Event('change', { bubbles: true }));
      fixture.detectChanges();
      expect(prefs().showNumbers()).toBe(true);
      expect(choices('tv-custom-page-label').map((b) => b.textContent?.trim())).toEqual([
        'Direções',
        'Números',
        'Última usada',
      ]);
      expect(root.querySelector('#tv-custom-speed')).toBeNull();

      const touchpad = toggle('tv-custom-touchpad');
      touchpad.checked = true;
      touchpad.dispatchEvent(new Event('change', { bubbles: true }));
      fixture.detectChanges();
      expect(prefs().showTouchpad()).toBe(true);
      expect(choices('tv-custom-page-label').map((b) => b.textContent?.trim())).toEqual([
        'Direções',
        'Números',
        'Touchpad',
        'Última usada',
      ]);
      expect(speed()).not.toBeNull();
    });

    it('marks Direções as the start page when the saved one was turned off', () => {
      enableStagePages();
      choices('tv-custom-page-label')[2].click();
      fixture.detectChanges();
      expect(pressed('tv-custom-page-label')).toEqual(['Touchpad']);
      prefs().set({ showTouchpad: false });
      fixture.detectChanges();
      expect(pressed('tv-custom-page-label')).toEqual(['Direções']);
    });
  });

  describe('the removed shortcut suggestions', () => {
    beforeEach(open);

    it('has no row to bring them back while none was removed', () => {
      expect(button('Mostrar sugestões de atalhos')).toBeUndefined();
    });

    it('brings them back from here, and the row goes away with the focus kept on Concluir', async () => {
      prefs().set({ dismissedSuggestions: ['netflix', 'max'] });
      fixture.detectChanges();
      expect(button('Mostrar sugestões de atalhos')).toBeDefined();
      button('Mostrar sugestões de atalhos').click();
      fixture.detectChanges();
      expect(prefs().dismissedSuggestions()).toEqual([]);
      expect(button('Mostrar sugestões de atalhos')).toBeUndefined();
      expect(document.activeElement).toBe(button('Concluir'));
    });
  });

  describe('Restaurar padrão', () => {
    beforeEach(open);

    it('puts every choice back, empties the field and leaves the focus on Concluir', () => {
      enableStagePages();
      type('Sala');
      choices('tv-custom-size-label')[0].click();
      choices('tv-custom-layout-label')[1].click();
      toggle('tv-custom-media').click();
      slide(1);
      expect(button('Restaurar padrão').disabled).toBe(false);

      button('Restaurar padrão').click();
      fixture.detectChanges();
      expect(field().value).toBe('');
      expect(prefs().title()).toBe('TV');
      expect(prefs().buttonSize()).toBe('comfortable');
      expect(prefs().showMedia()).toBe(true);
      expect(prefs().padSpeed()).toBe('normal');
      expect(prefs().showNumbers()).toBe(false);
      expect(prefs().showTouchpad()).toBe(false);
      expect(root.querySelector('#tv-custom-speed')).toBeNull();
      expect(prefs().pillLayout()).toBe('sides');
      expect(pressed('tv-custom-size-label')).toEqual(['Confortável']);
      expect(pressed('tv-custom-layout-label')).toEqual(['Nas laterais']);
      expect(toggle('tv-custom-media').checked).toBe(true);
      expect(button('Restaurar padrão').disabled).toBe(true);
      expect(document.activeElement).toBe(button('Concluir'));
    });
  });

  describe('leaving', () => {
    beforeEach(open);

    it('Concluir closes the sheet and changes nothing', () => {
      type('Sala');
      button('Concluir').click();
      expect(closed).toHaveBeenCalledTimes(1);
      expect(prefs().title()).toBe('Sala');
    });

    it('Esc closes it the same way, and stops the browser from closing it twice', () => {
      const event = new Event('cancel', { cancelable: true });
      root.querySelector('dialog')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(closed).toHaveBeenCalledTimes(1);
    });

    it('a touch that begins and ends on the backdrop closes it the same way', () => {
      clickBackdrop(root.querySelector('dialog')!);
      expect(closed).toHaveBeenCalledTimes(1);
    });

    it('closes the dialog before notifying the page and returns focus to the opener', async () => {
      const opener = document.createElement('button');
      document.body.append(opener);
      opener.focus();
      await open();
      const dialog = root.querySelector('dialog')!;
      closed.mockImplementation(() => expect(dialog.open).toBe(false));

      button('Concluir').click();

      expect(closed).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(opener);
      opener.remove();
    });
  });

  describe('opening again', () => {
    it('starts with the name already chosen', async () => {
      prefs().set({ name: 'Quarto' });
      await open();
      expect(field().value).toBe('Quarto');
    });
  });

  describe('shortcut on the home screen', () => {
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    const row = () => root.querySelector<HTMLElement>('app-install-hint-row')!;

    it('has no row where there is nothing to offer (computer, or the app already installed)', async () => {
      await open();
      expect(row().hidden).toBe(true);
    });

    it('has one row on an iPhone, that opens the shared sheet even after "Não mostrar de novo"', async () => {
      TestBed.configureTestingModule({
        providers: [{ provide: INSTALL_ENV, useValue: { userAgent: IPHONE } }],
      });
      TestBed.inject(InstallHintService).never();
      await open();
      expect(row().hidden).toBe(false);
      expect(row().querySelector('.ui-row-title')?.textContent).toBe('Adicionar à Tela de Início');
      row().querySelector('button')!.click();
      expect(TestBed.inject(InstallHintService).sheet()).toBe('manual');
    });
  });
});
