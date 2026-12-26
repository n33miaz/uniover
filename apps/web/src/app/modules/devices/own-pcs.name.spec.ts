import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { DevicesApi } from './devices-api';
import { OwnPcName } from './own-pcs.name';

describe('OwnPcName edge cases', () => {
  const api = { renameOwn: vi.fn() };
  const online = signal(true);

  beforeEach(() => {
    online.set(true);
    api.renameOwn.mockReset().mockResolvedValue('Sala');
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: api },
        { provide: ConnectivityService, useValue: { online } },
      ],
    });
  });

  async function edit() {
    const fixture = TestBed.createComponent(OwnPcName);
    fixture.componentRef.setInput('pcId', 'a1');
    fixture.componentRef.setInput('name', 'PC de casa');
    const renamed = vi.fn();
    const gone = vi.fn();
    fixture.componentInstance.renamed.subscribe(renamed);
    fixture.componentInstance.gone.subscribe(gone);
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    };
    const find = <T extends HTMLElement>(selector: string) => el.querySelector<T>(selector);
    const field = () => find<HTMLInputElement>('input')!;
    const saveButton = () => find<HTMLButtonElement>('.rename-save')!;
    const type = async (value: string) => {
      field().value = value;
      field().dispatchEvent(new Event('input'));
      await settle();
    };
    /** Sends the form itself, past the disabled button. */
    const submit = async () => {
      find('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    };
    const escape = async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await settle();
    };
    await settle();
    find<HTMLButtonElement>('.rename')!.click();
    await settle();
    return { fixture, find, field, saveButton, type, submit, escape, settle, renamed, gone };
  }

  it.each(['', '   '])('sends nothing for the name "%s"', async (name) => {
    const { saveButton, type, submit } = await edit();
    await type(name);
    expect(saveButton().disabled).toBe(true);
    await submit();
    expect(api.renameOwn).not.toHaveBeenCalled();
  });

  it('accepts a single character and limits the field to 60', async () => {
    const { field, saveButton, type } = await edit();
    await type('A');
    expect(saveButton().disabled).toBe(false);
    expect(field().maxLength).toBe(60);
  });

  it('sends nothing when the network drops during the edition', async () => {
    const { submit } = await edit();
    online.set(false);
    await submit();
    expect(api.renameOwn).not.toHaveBeenCalled();
  });

  it('emits the stored name, not the typed one', async () => {
    api.renameOwn.mockResolvedValue('Sala de estar');
    const { type, submit, renamed } = await edit();
    await type('Sala');
    await submit();
    expect(renamed).toHaveBeenCalledExactlyOnceWith('Sala de estar');
  });

  it('closes on Escape and gives the focus back to the button', async () => {
    const { find, escape } = await edit();
    await escape();
    expect(find('form')).toBeNull();
    expect(document.activeElement).toBe(find('.rename'));
  });

  it('cannot be cancelled or sent twice while saving', async () => {
    let finish: (name: string) => void = () => undefined;
    api.renameOwn.mockReturnValue(new Promise<string>((resolve) => (finish = resolve)));
    const { find, field, saveButton, submit, escape, settle } = await edit();
    await submit();
    await submit();
    await escape();
    expect(api.renameOwn).toHaveBeenCalledTimes(1);
    expect(field().readOnly).toBe(true);
    expect(saveButton().disabled).toBe(true);
    expect(find<HTMLButtonElement>('.rename-cancel')!.disabled).toBe(true);
    finish('PC de casa');
    await settle();
    expect(find('form')).toBeNull();
  });

  it.each([
    ['the network fails', networkProblem(), 'Sem conexão. Tente de novo.'],
    [
      'the server fails',
      new ApiProblem(500, 'server', 'x'),
      'Não foi possível renomear agora. Tente de novo.',
    ],
    ['the error is unknown', new Error('x'), 'Não foi possível renomear agora. Tente de novo.'],
  ])('explains when %s, until the person types again', async (_, failure, message) => {
    api.renameOwn.mockRejectedValue(failure);
    const { find, field, type, submit } = await edit();
    await submit();
    expect(find('[role="alert"]')?.textContent?.trim()).toBe(message);
    expect(field().getAttribute('aria-invalid')).toBe('true');
    await type('Sala');
    expect(find('[role="alert"]')).toBeNull();
    expect(field().getAttribute('aria-invalid')).toBeNull();
  });

  it('reports a computer that is gone', async () => {
    api.renameOwn.mockRejectedValue(new ApiProblem(404, 'not-found', 'x'));
    const { submit, gone, renamed } = await edit();
    await submit();
    expect(gone).toHaveBeenCalledOnce();
    expect(renamed).not.toHaveBeenCalled();
  });

  it.each([
    ['success', () => Promise.resolve('Sala')],
    ['404', () => Promise.reject(new ApiProblem(404, 'not-found', 'x'))],
  ])('emits nothing for a %s that arrives after the screen closed', async (_, answer) => {
    let finish: () => void = () => undefined;
    api.renameOwn.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)).then(answer));
    const { fixture, submit, renamed, gone } = await edit();
    await submit();
    fixture.destroy();
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    expect(renamed).not.toHaveBeenCalled();
    expect(gone).not.toHaveBeenCalled();
  });
});
