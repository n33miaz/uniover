import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ApiProblem } from '../../core/auth/api-problem';
import { StepUpService } from '../../core/auth/step-up/step-up.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { DevicesApi, OwnPc } from './devices-api';
import { OwnPcs } from './own-pcs';

const HOME: OwnPc = {
  id: 'a1',
  slug: 'agent:casa',
  name: 'PC de casa',
  platform: 'windows',
  createdAt: '2026-10-18T12:00:00Z',
  lastSeenAt: '2026-10-19T09:00:00Z',
  connected: true,
  agentVersion: '0.1.0',
  updatePending: false,
  canUnlock: false,
};
const WORK: OwnPc = { ...HOME, id: 'a2', name: 'Notebook', connected: false, updatePending: true };

describe('OwnPcs', () => {
  const api = {
    listOwn: vi.fn(),
    revokeOwn: vi.fn(),
    renameOwn: vi.fn(),
    unlockTrustCode: vi.fn(),
    approveUnlock: vi.fn(),
  };
  const online = signal(true);

  beforeEach(() => {
    online.set(true);
    api.listOwn.mockReset().mockResolvedValue([HOME, WORK]);
    api.revokeOwn.mockReset().mockResolvedValue(undefined);
    api.renameOwn.mockReset().mockImplementation((_, name: string) => Promise.resolve(name));
    api.unlockTrustCode.mockReset().mockResolvedValue('7KQ2-M4TD-0XPA-9BCE');
    api.approveUnlock.mockReset().mockResolvedValue(1);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: DevicesApi, useValue: api },
        { provide: ConnectivityService, useValue: { online } },
        { provide: StepUpService, useValue: { confirm: () => Promise.resolve(true) } },
      ],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(OwnPcs);
    const notices: { text: string | null; error: boolean }[] = [];
    fixture.componentInstance.notice.subscribe((notice) => notices.push(notice));
    fixture.componentInstance.retried.subscribe(() => void fixture.componentInstance.load());
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const click = async (selector: string) => {
      el.querySelector<HTMLButtonElement>(selector)!.click();
      await settle();
    };
    const names = () => Array.from(el.querySelectorAll('.name')).map((name) => name.textContent);
    await settle();
    return { fixture, el, click, names, notices, settle };
  }

  it('shows each computer with its connection and a pending update', async () => {
    const { el, names } = await render();
    expect(names()).toEqual(['PC de casa', 'Notebook']);
    const [home, work] = Array.from(el.querySelectorAll('.item'));
    expect(home.querySelector('.connection')?.textContent).toBe('Conectado agora');
    expect(home.querySelector('.update-state')).toBeNull();
    expect(work.querySelector('.connection')?.textContent).toContain('Sem contato desde');
    expect(work.querySelector('.update-state')?.textContent).toBe('Atualização pronta');
    expect(work.querySelector('.version')?.textContent).toBe(`Versão ${WORK.agentVersion}`);
  });

  it('says "Desconectado" for a computer that never made contact', async () => {
    api.listOwn.mockResolvedValue([{ ...WORK, lastSeenAt: null }]);
    const { el } = await render();
    expect(el.querySelector('.connection')?.textContent).toBe('Desconectado');
  });

  it('explains the empty list', async () => {
    api.listOwn.mockResolvedValue([]);
    const { el } = await render();
    expect(el.querySelector('.empty')?.textContent).toContain('Nenhum computador conectado.');
  });

  it('holds the place of the list while it loads', async () => {
    api.listOwn.mockReturnValue(new Promise(() => undefined));
    const { el } = await render();
    expect(el.querySelector('app-loading-skeleton')).not.toBeNull();
    expect(el.querySelector('.empty, .item')).toBeNull();
  });

  it('says the list failed and reads it again on request', async () => {
    api.listOwn.mockRejectedValueOnce(new ApiProblem(500, 'server', 'Falhou'));
    const { el, click, names } = await render();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Não foi possível carregar');
    await click('.retry');
    expect(el.querySelector('[role=alert]')).toBeNull();
    expect(names()).toEqual(['PC de casa', 'Notebook']);
  });

  it('shows nothing to an account without the PC module', async () => {
    api.listOwn.mockRejectedValue(new ApiProblem(403, 'forbidden', 'Sem acesso'));
    const { el } = await render();
    expect(el.textContent?.trim()).toBe('');
  });

  it('keeps the list and turns the removal off without a network', async () => {
    const { el, names, settle } = await render();
    online.set(false);
    await settle();
    expect(names()).toHaveLength(2);
    expect(el.querySelector<HTMLButtonElement>('.revoke')!.disabled).toBe(true);
    expect(el.querySelector('.note')?.textContent).toContain('Sem conexão');
  });

  it('ignores an older reading that arrives after a newer one', async () => {
    let finish: (list: OwnPc[]) => void = () => undefined;
    api.listOwn.mockReturnValueOnce(new Promise<OwnPc[]>((resolve) => (finish = resolve)));
    const { fixture, names, settle } = await render();
    await fixture.componentInstance.load();
    finish([HOME]);
    await settle();
    expect(names()).toEqual(['PC de casa', 'Notebook']);
  });

  it('removes the confirmed computer only once, even with a second click', async () => {
    let finish: () => void = () => undefined;
    api.revokeOwn.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { fixture, el, click, names, notices, settle } = await render();
    await click('.revoke');
    expect(el.querySelector('.question')?.textContent).toContain('Tirar o acesso de PC de casa?');
    const confirm = el.querySelector<HTMLButtonElement>('.confirm .danger')!;
    confirm.click();
    // Antes de a tela redesenhar o botão desligado: quem segura o segundo pedido é a própria ação.
    confirm.click();
    fixture.detectChanges();
    expect(confirm.disabled).toBe(true);
    api.listOwn.mockResolvedValue([WORK]);
    finish();
    await settle();
    expect(api.revokeOwn.mock.calls).toEqual([['a1']]);
    expect(names()).toEqual(['Notebook']);
    expect(notices.at(-1)).toEqual({ text: 'Acesso do computador removido.', error: false });
  });

  it('removes nothing when the confirmation is cancelled', async () => {
    const { el, click, names } = await render();
    await click('.revoke');
    await click('.confirm .secondary');
    expect(el.querySelector('.confirm')).toBeNull();
    expect(api.revokeOwn).not.toHaveBeenCalled();
    expect(names()).toHaveLength(2);
  });

  it('reads the list again when the computer is already gone', async () => {
    api.revokeOwn.mockRejectedValue(new ApiProblem(404, 'not-found', 'Não encontrado'));
    const { click, names, notices } = await render();
    await click('.revoke');
    api.listOwn.mockResolvedValue([WORK]);
    await click('.confirm .danger');
    expect(api.listOwn).toHaveBeenCalledTimes(2);
    expect(names()).toEqual(['Notebook']);
    expect(notices.some((notice) => notice.error)).toBe(false);
  });

  it('keeps the computer and says so when the removal fails', async () => {
    api.revokeOwn.mockRejectedValue(new ApiProblem(500, 'server', 'Falhou'));
    const { el, click, names, notices } = await render();
    await click('.revoke');
    await click('.confirm .danger');
    expect(names()).toHaveLength(2);
    expect(el.querySelector('.confirm')).toBeNull();
    expect(notices.at(-1)).toEqual({
      text: 'Não foi possível tirar o acesso agora. Tente de novo.',
      error: true,
    });
  });

  describe('renaming', () => {
    async function renderRename() {
      const view = await render();
      const item = (index: number) => view.el.querySelectorAll('.item')[index];
      const field = (index: number) => item(index).querySelector('input');
      const open = async (index: number) => {
        item(index).querySelector<HTMLButtonElement>('.rename')!.click();
        await view.settle();
      };
      const type = async (index: number, value: string) => {
        field(index)!.value = value;
        field(index)!.dispatchEvent(new Event('input'));
        await view.settle();
      };
      const save = async (index: number) => {
        item(index).querySelector<HTMLButtonElement>('.rename-save')!.click();
        await view.settle();
      };
      return { ...view, item, field, open, type, save };
    }

    it('names the computer on every control', async () => {
      const { item, field, open } = await renderRename();
      expect(item(0).querySelector('.rename')?.getAttribute('aria-label')).toBe(
        'Renomear PC de casa',
      );
      await open(0);
      expect(field(0)?.getAttribute('aria-label')).toBe('Novo nome de PC de casa');
      expect(item(0).querySelector('.rename-save')?.getAttribute('aria-label')).toBe(
        'Salvar o novo nome de PC de casa',
      );
      expect(item(0).querySelector('.rename-cancel')?.getAttribute('aria-label')).toBe(
        'Cancelar a troca de nome de PC de casa',
      );
    });

    it('keeps two computers in edition apart and saves only the chosen one', async () => {
      const { names, field, open, type, save, notices } = await renderRename();
      await open(0);
      await open(1);
      await type(0, 'Sala');
      await type(1, '  Escritório ');
      api.listOwn.mockResolvedValue([HOME, { ...WORK, name: 'Escritório' }]);
      await save(1);
      expect(api.renameOwn.mock.calls).toEqual([['a2', 'Escritório']]);
      expect(names()).toEqual(['PC de casa', 'Escritório']);
      expect(field(0)?.value).toBe('Sala');
      expect(field(1)).toBeNull();
      expect(notices.at(-1)).toEqual({ text: 'Nome do computador alterado.', error: false });
    });

    it('changes nothing when cancelled', async () => {
      const { item, names, field, open, type, settle } = await renderRename();
      await open(0);
      await type(0, 'Sala');
      item(0).querySelector<HTMLButtonElement>('.rename-cancel')!.click();
      await settle();
      expect(field(0)).toBeNull();
      expect(names()).toEqual(['PC de casa', 'Notebook']);
      expect(api.renameOwn).not.toHaveBeenCalled();
    });

    it('keeps what was typed and says why when the name is refused', async () => {
      api.renameOwn.mockRejectedValue(new ApiProblem(400, 'validation', 'Inválido'));
      const { item, field, open, type, save } = await renderRename();
      await open(0);
      await type(0, '-Sala');
      await save(0);
      expect(field(0)?.value).toBe('-Sala');
      expect(item(0).querySelector('[role=alert]')?.textContent).toContain('Use letras, números');
    });

    it('reads the list again when the computer is already gone', async () => {
      api.renameOwn.mockRejectedValue(new ApiProblem(404, 'not-found', 'Não encontrado'));
      const { names, open, type, save } = await renderRename();
      await open(0);
      await type(0, 'Sala');
      api.listOwn.mockResolvedValue([WORK]);
      await save(0);
      expect(names()).toEqual(['Notebook']);
    });

    it('turns renaming off without a network', async () => {
      const { item, open, settle } = await renderRename();
      await open(0);
      online.set(false);
      await settle();
      expect(item(0).querySelector<HTMLButtonElement>('.rename-save')!.disabled).toBe(true);
      expect(item(1).querySelector<HTMLButtonElement>('.rename')!.disabled).toBe(true);
    });
  });

  describe('screen unlock approval', () => {
    const READY = [HOME, WORK].map((pc) => ({ ...pc, connected: true, canUnlock: true }));

    async function renderReady(list: readonly OwnPc[], unlockReady = true) {
      api.listOwn.mockResolvedValue(list);
      const view = await render();
      view.fixture.componentRef.setInput('unlockReady', unlockReady);
      await view.settle();
      const item = (index: number) => view.el.querySelectorAll('.item')[index];
      const approve = (index: number) => item(index).querySelector<HTMLButtonElement>('.approve');
      const reload = async (next: readonly OwnPc[]) => {
        api.listOwn.mockResolvedValue(next);
        await view.fixture.componentInstance.load();
        await view.settle();
      };
      return { ...view, item, approve, reload };
    }

    it('offers the button only on the computer that can be unlocked, and names it', async () => {
      const { el, approve } = await renderReady([HOME, READY[1]]);
      expect(el.querySelectorAll('.approve')).toHaveLength(1);
      expect(approve(0)).toBeNull();
      expect(approve(1)?.getAttribute('aria-label')).toBe('Liberar Tela de Bloqueio de Notebook');
    });

    it('offers no button while the account cannot confirm with a passkey', async () => {
      const { el } = await renderReady(READY, false);
      expect(el.querySelector('.approve')).toBeNull();
    });

    it('still offers the button when the code of the lock cannot be read', async () => {
      api.unlockTrustCode.mockRejectedValue(new ApiProblem(500, 'server', 'Falhou'));
      const { el } = await renderReady(READY);
      expect(el.querySelectorAll('.approve')).toHaveLength(2);
    });

    it('keeps the wait and the refusal of one computer away from the other', async () => {
      const { item, approve, settle } = await renderReady(READY);
      api.approveUnlock.mockRejectedValueOnce(new ApiProblem(429, 'unlock-rate-limited', 'Espere'));
      approve(0)!.click();
      await settle();
      expect(item(0).textContent).toContain('Muitas tentativas');
      expect(approve(0)!.disabled).toBe(true);
      expect(item(1).textContent).not.toContain('Muitas tentativas');
      expect(approve(1)!.disabled).toBe(false);

      approve(1)!.click();
      await settle();
      expect(api.approveUnlock.mock.calls).toEqual([['a1'], ['a2']]);
      expect(item(1).textContent).toContain('1 conexão aberta.');
      expect(item(0).textContent).not.toContain('conexão aberta');
    });

    it('takes the button away when the list is read again with the computer off', async () => {
      const { approve, item, reload } = await renderReady(READY);
      await reload([{ ...READY[0], connected: false, canUnlock: false }, READY[1]]);
      expect(approve(0)).toBeNull();
      expect(item(0).querySelector('app-unlock-approve')?.childElementCount).toBe(0);
      expect(approve(1)).not.toBeNull();
    });

    it('finishes a running approval and shows its result after the button left', async () => {
      let finish: (opened: number) => void = () => undefined;
      api.approveUnlock.mockReturnValue(new Promise<number>((resolve) => (finish = resolve)));
      const { approve, item, reload, settle } = await renderReady(READY);
      approve(0)!.click();
      await settle();
      await reload([{ ...READY[0], connected: false, canUnlock: false }, READY[1]]);
      expect(approve(0)).toBeNull();
      finish(2);
      await settle();
      expect(item(0).textContent).toContain('2 conexões abertas.');
      expect(item(1).textContent).not.toContain('conexões abertas');
    });
  });

  it('stays quiet when the answer arrives after the screen closed', async () => {
    let fail: (error: unknown) => void = () => undefined;
    api.revokeOwn.mockReturnValue(new Promise<void>((_, reject) => (fail = reject)));
    const { fixture, click, notices } = await render();
    await click('.revoke');
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.danger')!.click();
    const before = notices.length;
    fixture.destroy();
    fail(new ApiProblem(500, 'server', 'Falhou'));
    await new Promise((done) => setTimeout(done));
    expect(notices).toHaveLength(before);
  });
});
