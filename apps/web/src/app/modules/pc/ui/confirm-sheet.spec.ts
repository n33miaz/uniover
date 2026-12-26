import { TestBed } from '@angular/core/testing';
import { PcConfirmSheet } from './confirm-sheet';

function setup(danger?: boolean) {
  const fixture = TestBed.createComponent(PcConfirmSheet);
  fixture.componentRef.setInput('heading', 'Enviar?');
  fixture.componentRef.setInput('text', 'São 3 MB no total.');
  fixture.componentRef.setInput('confirmLabel', 'Enviar');
  if (danger !== undefined) fixture.componentRef.setInput('danger', danger);
  document.body.append(fixture.nativeElement);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, confirm: root.querySelectorAll('button')[1] };
}

describe('PcConfirmSheet', () => {
  it('é vermelha só no que faz perder algo', () => {
    const risky = setup();
    expect(risky.confirm.classList).toContain('danger');
    risky.fixture.destroy();
    const plain = setup(false);
    expect(plain.confirm.classList).not.toContain('danger');
    expect(plain.confirm.classList).toContain('primary');
    plain.fixture.destroy();
  });

  it('sai como as outras folhas: só avisa no fim da saída, e um segundo toque não confirma de novo', async () => {
    const { fixture, confirm } = setup();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLDialogElement;
    let end = (): void => undefined;
    const finished = new Promise<void>((resolve) => (end = resolve));
    dialog.getAnimations = () => [{ finished } as unknown as Animation];
    const confirmed = vi.fn(() => fixture.componentInstance.close());
    const closed = vi.fn();
    fixture.componentInstance.confirmed.subscribe(confirmed);
    fixture.componentInstance.closed.subscribe(closed);

    confirm.click();
    confirm.click();
    expect(dialog.classList).toContain('closing');
    expect(confirmed).toHaveBeenCalledOnce();
    expect(closed).not.toHaveBeenCalled();

    end();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(dialog.open).toBe(false);
    fixture.destroy();
  });
});
