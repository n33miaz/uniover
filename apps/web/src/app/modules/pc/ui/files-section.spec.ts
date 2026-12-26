import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { PcFiles } from '../data/pc-files';
import { createFakePcFiles } from '../data/pc-files-test-kit';
import { PcFilesSection } from './files-section';
import { PcFilesLeave } from './pc-files-leave';

describe('PcFilesSection', () => {
  let files: ReturnType<typeof createFakePcFiles>;
  let fixture: ReturnType<typeof TestBed.createComponent<PcFilesSection>>;
  let root: HTMLElement;

  const button = (action: string) =>
    root.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
  const text = (selector: string) =>
    root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
  function pick(...picked: File[]): void {
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: picked });
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  beforeEach(() => {
    files = createFakePcFiles();
    TestBed.configureTestingModule({
      providers: [
        { provide: PcFiles, useValue: files },
        { provide: PcFilesLeave, useValue: {} },
      ],
    });
    fixture = TestBed.createComponent(PcFilesSection);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });
  afterEach(() => fixture.destroy());

  it('at rest offers to send and to see what the PC received, and asks nothing of it', () => {
    expect(text('h2')).toBe('Arquivos');
    expect(button('send')?.textContent?.trim()).toBe('Enviar Arquivos ao PC');
    expect(button('list')?.textContent?.trim()).toBe('Arquivos Recebidos');
    expect(root.querySelector<HTMLInputElement>('input[type="file"]')?.multiple).toBe(true);
    expect(files.list).not.toHaveBeenCalled();
  });

  it('sends what was picked', () => {
    const file = new File(['a'], 'a');
    pick(file);
    expect(files.send).toHaveBeenCalledWith([file]);
  });

  it('asks before sending too much at once, and sends only after the yes', () => {
    files.needsConfirmation.mockReturnValue(true);
    pick(new File(['aa'], 'a'), new File(['bb'], 'b'));
    expect(files.send).not.toHaveBeenCalled();
    expect(text('dialog h2')).toBe('Enviar 2 Arquivos ao PC?');
    expect(text('dialog .text')).toBe('São 4 B no total.');
    root.querySelector<HTMLButtonElement>('dialog .primary')!.click();
    fixture.detectChanges();
    expect(files.send).toHaveBeenCalledOnce();
    expect(root.querySelector('dialog')).toBeNull();
  });

  it('shows the transfer in one row, tells a cut, and cancels', () => {
    const now = { name: 'foto.jpg', percent: 42, position: 3, total: 5, cut: false };
    files.progress.set(now);
    fixture.detectChanges();
    expect(text('.progress')).toBe('foto.jpg · 42% · 3 de 5');
    expect(root.querySelector('.progress')?.getAttribute('aria-valuenow')).toBe('42');
    expect(root.textContent).not.toContain('A conexão caiu');
    files.progress.set({ ...now, cut: true });
    fixture.detectChanges();
    expect(text('[role="status"]')).toBe('A conexão caiu. Continua de onde parou.');
    button('cancel')!.click();
    expect(files.cancel).toHaveBeenCalledOnce();
  });

  it.each([
    ['person', true],
    ['closed', false],
  ] as const)('a door closed (%s) is one line, never a dead button', (kind, again) => {
    files.door.set({ kind, text: 'Aceite no PC para continuar.' });
    fixture.detectChanges();
    expect(text('[data-door]')).toBe('Aceite no PC para continuar.');
    expect(button('send')).toBeNull();
    expect(button('list')).toBeNull();
    expect(button('retry') !== null).toBe(again);
    button('retry')?.click();
    expect(files.retry).toHaveBeenCalledTimes(again ? 1 : 0);
  });

  it('lists what the PC received, with a line in place of the button that would not work', () => {
    button('list')!.click();
    expect(files.list).toHaveBeenCalledOnce();
    files.inbox.set([
      { name: 'nota.pdf', size: 2048, onPc: true },
      { name: 'filme.mp4', size: files.receiveLimit + 1, onPc: true },
      { name: 'nuvem.txt', size: 1, onPc: false },
    ]);
    fixture.detectChanges();
    const rows = [...root.querySelectorAll('.inbox li')];
    expect(rows.map((row) => row.querySelector('button') !== null)).toEqual([true, false, false]);
    expect(rows[0].querySelector('.size')?.textContent).toBe('2 KB');
    expect(rows[1].textContent).toContain('Passa do limite de 200 MB.');
    expect(rows[2].textContent).toContain('Está só na nuvem.');
    rows[0].querySelector('button')!.click();
    expect(files.bring).toHaveBeenCalledWith({ name: 'nota.pdf', size: 2048, onPc: true });

    files.inbox.set([]);
    fixture.detectChanges();
    expect(root.textContent).toContain('Nenhum arquivo recebido ainda.');
  });

  it('names a few failures and counts the rest', () => {
    files.failures.set(['a: x', 'b: x', 'c: x', 'd: x', 'e: x']);
    fixture.detectChanges();
    const lines = [...root.querySelectorAll('.failures p')].map((line) => line.textContent);
    expect(lines).toEqual(['a: x', 'b: x', 'c: x', 'E mais 2 não foram trocados.']);
  });

  it('offers the page of the folders only when the PC publishes more than the received files', async () => {
    expect(button('manage')).toBeNull();
    files.manages.set(true);
    fixture.detectChanges();
    expect(button('manage')?.textContent?.trim()).toBe('Gerenciar Arquivos');
    expect(files.list).not.toHaveBeenCalled();

    const go = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const sheet = document.createElement('dialog');
    const dismissed = vi.fn();
    sheet.addEventListener('cancel', dismissed);
    root.replaceWith(sheet);
    sheet.append(root);
    button('manage')!.click();
    expect(go).toHaveBeenCalledWith('/pc/arquivos');
    await vi.waitFor(() => expect(dismissed).toHaveBeenCalledOnce());
    sheet.remove();
  });

  it('closing it forgets what it told, and never the transfer', () => {
    fixture.destroy();
    expect(files.clear).toHaveBeenCalledOnce();
    expect(files.cancel).not.toHaveBeenCalled();
  });
});
