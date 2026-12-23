import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { DevicesApi } from './devices-api';
import { SCAN_CONNECT_CONFIG, ScanConnect } from './scan-connect';

@Component({
  imports: [ScanConnect],
  template: `<app-scan-connect
    [reading]="reading()"
    (changed)="changes = changes + 1"
    (confirm)="confirm = $event"
  />`,
})
class Host {
  readonly reading = signal({ code: 'BCDF-2345' });
  changes = 0;
  confirm: string | null = null;
}

describe('ScanConnect', () => {
  const api = { connectByCode: vi.fn(), undoConnect: vi.fn() };
  const SALA = { id: 'pc-1', name: 'PC da Sala' };

  beforeEach(() => {
    api.connectByCode.mockReset().mockResolvedValue(SALA);
    api.undoConnect.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: DevicesApi, useValue: api },
        { provide: SCAN_CONNECT_CONFIG, useValue: { retryMs: 5, maxMs: 60_000 } },
      ],
    });
  });

  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const says = (text: string) =>
      vi.waitFor(() => {
        fixture.detectChanges();
        expect(el.textContent).toContain(text);
      });
    return { fixture, el, says, host: fixture.componentInstance };
  }

  it('connects from the reading alone and shows the name with an undo', async () => {
    const { el, says, host } = await render();
    await says('PC da Sala conectado');
    expect(api.connectByCode).toHaveBeenCalledExactlyOnceWith('BCDF-2345');
    expect(host.changes).toBe(1);
    el.querySelector<HTMLButtonElement>('button.undo')!.click();
    await says('PC da Sala foi desconectado.');
    expect(api.undoConnect).toHaveBeenCalledExactlyOnceWith('pc-1');
    expect(host.changes).toBe(2);
    expect(el.querySelector('button.undo')).toBeNull();
  });

  it('keeps the undo at hand when it fails', async () => {
    api.undoConnect.mockRejectedValueOnce(networkProblem());
    const { el, says } = await render();
    await says('PC da Sala conectado');
    el.querySelector<HTMLButtonElement>('button.undo')!.click();
    await says('Não foi possível desfazer agora.');
    expect(el.querySelector('button.undo')).not.toBeNull();
  });

  it('hands over to the confirmation when the server cannot tell whose computer it is', async () => {
    api.connectByCode.mockRejectedValue(new ApiProblem(409, 'pairing-confirmation-required', 'x'));
    const { el, host } = await render();
    await vi.waitFor(() => expect(host.confirm).toBe('BCDF-2345'));
    expect(el.textContent).not.toContain('conectado');
  });

  it('goes on by itself when the connection comes back', async () => {
    api.connectByCode.mockReset().mockRejectedValueOnce(networkProblem()).mockResolvedValue(SALA);
    const { says } = await render();
    await says('PC da Sala conectado');
    expect(api.connectByCode).toHaveBeenCalledTimes(2);
  });

  it('says what to do with an expired code and takes the new one', async () => {
    api.connectByCode
      .mockReset()
      .mockRejectedValueOnce(new ApiProblem(404, 'pairing-not-found', 'x'))
      .mockResolvedValue(SALA);
    const { fixture, says } = await render();
    await says('Leia o QR que está agora na tela do computador.');
    fixture.componentInstance.reading.set({ code: 'GHJK-6789' });
    await says('PC da Sala conectado');
    expect(api.connectByCode).toHaveBeenLastCalledWith('GHJK-6789');
  });
});
