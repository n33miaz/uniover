import { TestBed } from '@angular/core/testing';
import { PwaUpdateService, SHOW_UPDATE_NOTICE, UPDATE_TAP_NOTICE_KEY } from './pwa-update.service';
import { UpdateBanner } from './update-banner';

describe('UpdateBanner', () => {
  // A faixa com o botão só existe com o aviso ligado (desligado por padrão, ver o bloco seguinte).
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [{ provide: SHOW_UPDATE_NOTICE, useValue: true }],
    });
  });

  function mount() {
    const service = TestBed.inject(PwaUpdateService);
    const fixture = TestBed.createComponent(UpdateBanner);
    const el = fixture.nativeElement as HTMLElement;
    return { service, fixture, el };
  }

  const key = (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };

  it('shows the notice and the button only when an update is ready', async () => {
    const { service, fixture, el } = mount();
    const apply = vi.spyOn(service, 'applyUpdate').mockResolvedValue(undefined);
    await fixture.whenStable();
    expect(el.querySelector('button')).toBeNull();

    service.updateReady.set(true);
    await fixture.whenStable();
    expect(el.textContent).toContain('Nova versão disponível');
    expect(el.querySelector('.ui-collapse > .ui-collapse-inner > .banner')).not.toBeNull();
    el.querySelector('button')!.click();
    expect(apply).toHaveBeenCalled();
  });

  it('keeps the button while a mandatory reload is deferred by unsaved work', async () => {
    const { service, fixture, el } = mount();
    const apply = vi.spyOn(service, 'applyUpdate').mockResolvedValue(undefined);
    service.updateReady.set(true);
    service.mandatoryReload.set(true);
    await fixture.whenStable();

    expect(el.textContent).toContain('Atualização necessária: vamos atualizar quando for seguro');
    expect(el.textContent).not.toContain('atualizando automaticamente');

    service.navigationHeld.set(true);
    await fixture.whenStable();
    expect(el.textContent).toContain('Atualização necessária: termine o que está fazendo');

    service.navigationHeld.set(false);
    service.navigationBlocked.set(true);
    await fixture.whenStable();
    expect(el.textContent).toContain('Atualização necessária: salve ou descarte para continuar');

    const button = el.querySelector<HTMLButtonElement>('.banner button')!;
    expect(button.disabled).toBe(false);
    button.click();
    expect(apply).toHaveBeenCalledTimes(1);

    service.updateDeciding.set(true);
    await fixture.whenStable();
    expect(button.disabled).toBe(true);
  });

  it('asks to close the other tabs, with a button, when they hold a mandatory reload', async () => {
    const { service, fixture, el } = mount();
    const apply = vi.spyOn(service, 'applyUpdate').mockResolvedValue(undefined);
    service.updateReady.set(true);
    service.mandatoryReload.set(true);
    service.reloadHeldByTabs.set(true);
    await fixture.whenStable();

    expect(el.textContent).toContain('Atualização necessária: feche as outras abas do UniOver');
    expect(el.textContent).not.toContain('atualizando automaticamente');
    el.querySelector<HTMLButtonElement>('.banner button')!.click();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('does not hide a failed update behind the mandatory notice', async () => {
    const { service, fixture, el } = mount();
    service.updateReady.set(true);
    service.mandatoryReload.set(true);
    service.updateError.set(true);
    await fixture.whenStable();

    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Não deu para atualizar agora.',
    );
    expect(el.textContent).not.toContain('Atualização necessária');
    expect(el.querySelector('button')?.textContent?.trim()).toBe('Tentar de Novo');
  });

  it('says why a navigation did nothing, with a button that runs the update confirmation', async () => {
    const { service, fixture, el } = mount();
    const apply = vi.spyOn(service, 'applyUpdate').mockResolvedValue(undefined);
    service.updateReady.set(true);
    service.navigationBlocked.set(true);
    await fixture.whenStable();

    expect(el.textContent).toContain('Há uma versão nova: salve ou descarte para continuar');
    expect(el.textContent).not.toContain('Nova versão disponível');
    el.querySelector('button')!.click();
    expect(apply).toHaveBeenCalledTimes(1);

    service.navigationBlocked.set(false);
    await fixture.whenStable();
    expect(el.textContent).toContain('Nova versão disponível');
  });

  it('tells the person the new version waits (nothing to save) when only a session or the queue held the navigation', async () => {
    const { service, fixture, el } = mount();
    const apply = vi.spyOn(service, 'applyUpdate').mockResolvedValue(undefined);
    service.updateReady.set(true);
    service.navigationHeld.set(true);
    await fixture.whenStable();

    expect(el.textContent).toContain(
      'Há uma versão nova: atualize quando terminar o que está fazendo',
    );
    expect(el.textContent).not.toContain('salve ou descarte');
    el.querySelector('button')!.click();
    expect(apply).toHaveBeenCalledTimes(1);

    // Se também há algo a salvar, vale o aviso mais forte.
    service.navigationBlocked.set(true);
    await fixture.whenStable();
    expect(el.textContent).toContain('salve ou descarte');
  });

  it('keeps the button on "Atualizando…" and disabled while the tap is still deciding', async () => {
    const { service, fixture, el } = mount();
    service.updateReady.set(true);
    service.updateDeciding.set(true);
    await fixture.whenStable();

    const button = el.querySelector<HTMLButtonElement>('.banner button')!;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Atualizando…');
  });

  it('keeps the error hidden until reloading was impossible', async () => {
    const { service, fixture, el } = mount();
    service.updateReady.set(true);
    service.applyingUpdate.set(true);
    await fixture.whenStable();

    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(el.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
    expect(el.textContent).toContain('Atualizando…');

    service.applyingUpdate.set(false);
    service.updateError.set(true);
    await fixture.whenStable();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain(
      'Não deu para atualizar agora.',
    );
  });

  it('says once that the update did not finish and offers "Tentar de Novo" instead of the plain notice', async () => {
    const { service, fixture, el } = mount();
    const apply = vi.spyOn(service, 'applyUpdate').mockResolvedValue();
    service.updateReady.set(true);
    service.updateHeldByTabs.set(true);
    service.updateError.set(true);
    await fixture.whenStable();

    expect(el.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(el.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      'Não deu para atualizar. Feche as outras abas do UniOver.',
    );
    expect(el.textContent).not.toContain('Nova versão disponível');
    const button = el.querySelector<HTMLButtonElement>('button')!;
    expect(button.textContent?.trim()).toBe('Tentar de Novo');
    expect(button.disabled).toBe(false);
    button.click();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  describe('the confirmation dialog', () => {
    async function open(kind: 'mine' | 'other-tab' = 'mine') {
      const made = mount();
      made.service.updateReady.set(true);
      await made.fixture.whenStable();
      made.service.confirmingUpdate.set(kind);
      await made.fixture.whenStable();
      const dialog = made.el.querySelector<HTMLElement>('[role="alertdialog"]')!;
      const [keep, go] = Array.from(dialog.querySelectorAll('button'));
      return { ...made, dialog, keep, go };
    }

    it('is an in-app dialog (never window.confirm) that says the unsaved work is on this screen', async () => {
      const confirmSpy = vi.spyOn(window, 'confirm');
      const { dialog, keep, go, service } = await open('mine');
      const confirmUpdate = vi.spyOn(service, 'confirmUpdate').mockResolvedValue(undefined);

      expect(dialog.textContent).toContain('Atualizar agora?');
      expect(dialog.textContent).toContain('nesta tela');
      expect(keep.textContent).toContain('Continuar Editando');
      expect(go.textContent).toContain('Atualizar Mesmo Assim');

      keep.click();
      expect(service.confirmingUpdate()).toBeNull();
      expect(confirmUpdate).not.toHaveBeenCalled();

      go.click();
      expect(confirmUpdate).toHaveBeenCalledTimes(1);
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('says another open tab has unsaved work when that is the reason', async () => {
      const { dialog } = await open('other-tab');
      expect(dialog.textContent).toContain('Outra aba aberta tem algo não salvo');
      expect(dialog.textContent).toContain('ela vai precisar salvar e recarregar');
      expect(dialog.textContent).not.toContain('nesta tela');
      expect(dialog.textContent).not.toContain('se perde');
    });

    it('moves the focus into the dialog, onto the safe choice, and gives it back on close', async () => {
      const { service, fixture, el } = mount();
      service.updateReady.set(true);
      await fixture.whenStable();
      const noticeButton = el.querySelector<HTMLButtonElement>('.banner button')!;
      noticeButton.focus();
      expect(document.activeElement).toBe(noticeButton);

      service.confirmingUpdate.set('mine');
      await fixture.whenStable();
      const keep = el.querySelector<HTMLButtonElement>('[role="alertdialog"] button')!;
      expect(document.activeElement).toBe(keep);

      service.cancelUpdate();
      await fixture.whenStable();
      expect(el.querySelector('[role="alertdialog"]')).toBeNull();
      expect(document.activeElement).toBe(noticeButton);
    });

    it('closes on a real Escape key pressed on the focused element', async () => {
      const { service } = await open();
      const focused = document.activeElement!;
      expect(focused.closest('[role="alertdialog"]')).not.toBeNull();

      const event = key(focused, { key: 'Escape' });
      expect(event.defaultPrevented).toBe(true);
      expect(service.confirmingUpdate()).toBeNull();
    });

    it('keeps Tab and Shift+Tab inside the dialog', async () => {
      const { keep, go } = await open();

      go.focus();
      const forward = key(go, { key: 'Tab' });
      expect(forward.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(keep);

      const backward = key(keep, { key: 'Tab', shiftKey: true });
      expect(backward.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(go);
    });

    it('lets Tab move between the two buttons normally, and pulls a stray focus back in', async () => {
      const { keep, go, el } = await open();
      const middle = key(keep, { key: 'Tab' });
      expect(middle.defaultPrevented).toBe(false);

      const stray = document.createElement('button');
      document.body.appendChild(stray);
      stray.focus();
      const event = key(el.querySelector('[role="alertdialog"]')!, { key: 'Tab' });
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(keep);
      stray.remove();
      expect(go).toBeTruthy();
    });
  });
});

describe('UpdateBanner com o padrão (atualização automática, sem aviso)', () => {
  function mount() {
    const service = TestBed.inject(PwaUpdateService);
    const fixture = TestBed.createComponent(UpdateBanner);
    return { service, fixture, el: fixture.nativeElement as HTMLElement };
  }

  it('never shows the notice for a new version, a deferred reload or an update that did not finish', async () => {
    const { service, fixture, el } = mount();
    service.updateReady.set(true);
    await fixture.whenStable();
    expect(el.querySelector('.banner')).toBeNull();

    service.mandatoryReload.set(true);
    service.reloadHeldByTabs.set(true);
    await fixture.whenStable();
    expect(el.querySelector('.banner')).toBeNull();

    service.updateError.set(true);
    service.updateHeldByTabs.set(true);
    await fixture.whenStable();
    expect(el.querySelector('.banner')).toBeNull();
    expect(el.textContent).not.toContain('Atualizar');
  });

  it('brings the old notice back only on a device that opted in (diagnosis and the tap tests)', async () => {
    localStorage.setItem(UPDATE_TAP_NOTICE_KEY, '1');
    try {
      const { service, fixture, el } = mount();
      service.updateReady.set(true);
      await fixture.whenStable();
      expect(el.textContent).toContain('Nova versão disponível');
    } finally {
      localStorage.removeItem(UPDATE_TAP_NOTICE_KEY);
    }
  });

  it('shows no notice either when a navigation did not happen or the new version waits for the person', async () => {
    const { service, fixture, el } = mount();
    service.updateReady.set(true);
    service.mandatoryReload.set(true);
    service.navigationBlocked.set(true);
    await fixture.whenStable();
    expect(el.querySelector('.banner')).toBeNull();

    service.navigationBlocked.set(false);
    service.navigationHeld.set(true);
    await fixture.whenStable();
    expect(el.querySelector('.banner')).toBeNull();
    expect(el.querySelectorAll('button').length).toBe(0);
  });
});
