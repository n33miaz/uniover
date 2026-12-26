import { TestBed } from '@angular/core/testing';
import { PcFiles } from '../data/pc-files';
import { createFakePcFiles } from '../data/pc-files-test-kit';
import { PcFilesMoving } from './files-moving';

describe('PcFilesMoving', () => {
  let files: ReturnType<typeof createFakePcFiles>;
  let fixture: ReturnType<typeof TestBed.createComponent<PcFilesMoving>>;
  let root: HTMLElement;

  const draw = () => fixture.detectChanges();
  const saves = () => [...root.querySelectorAll<HTMLButtonElement>('button[data-action="save"]')];
  const failures = () => [...root.querySelectorAll('.failures p')].map((line) => line.textContent);

  beforeEach(() => {
    files = createFakePcFiles();
    TestBed.configureTestingModule({ providers: [{ provide: PcFiles, useValue: files }] });
    fixture = TestBed.createComponent(PcFilesMoving);
    root = fixture.nativeElement;
    draw();
  });
  afterEach(() => fixture.destroy());

  it('shows nothing while there is nothing on the way and nothing to tell', () => {
    expect(root.children).toHaveLength(0);
    expect(root.textContent?.trim()).toBe('');
  });

  it.each([0, 100])('tells a transfer at %i percent', (percent) => {
    files.progress.set({ name: 'a.txt', percent, position: 1, total: 1, cut: false });
    draw();

    const bar = root.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe(String(percent));
    expect(bar.getAttribute('aria-label')).toBe('a.txt');
  });

  it('draws how much has gone', () => {
    files.progress.set({ name: 'a.txt', percent: 40, position: 1, total: 1, cut: false });
    draw();
    const track = root.querySelector<HTMLElement>('.track')!;
    expect(track.style.getPropertyValue('--done')).toBe('0.4');
    expect(track.getAttribute('aria-hidden')).toBe('true');
  });

  it('lets a closed door explain a cut transfer, which can still be cancelled', () => {
    files.progress.set({ name: 'a.txt', percent: 10, position: 1, total: 2, cut: true });
    files.door.set({ kind: 'closed', text: 'Fechado.' });
    draw();

    expect([...root.querySelectorAll('.hint')].map((hint) => hint.textContent?.trim())).toEqual([
      'Fechado.',
    ]);
    expect(root.querySelector('button[data-action="cancel"]')).not.toBeNull();
  });

  it('saves the file of the line that was tapped, as many times as it is tapped', () => {
    const first = new File(['a'], 'a.txt');
    const second = new File(['b'], 'b.txt');
    files.ready.set([first, second]);
    draw();

    expect(saves().map((button) => button.getAttribute('aria-label'))).toEqual([
      'Salvar no Celular: a.txt',
      'Salvar no Celular: b.txt',
    ]);
    saves()[1].click();
    saves()[1].click();

    expect(files.save.mock.calls).toEqual([[second], [second]]);
  });

  it('names exactly three failures with no count of others', () => {
    files.failures.set(['a: x', 'b: x', 'c: x']);
    draw();

    expect(failures()).toEqual(['a: x', 'b: x', 'c: x']);
  });

  it('counts a single other failure in the singular', () => {
    files.failures.set(['a: x', 'b: x', 'c: x', 'd: x']);
    draw();

    expect(failures()).toEqual(['a: x', 'b: x', 'c: x', 'E mais 1 não foi trocado.']);
  });

  it('tells the same failure twice, and takes the alert away once cleared', () => {
    files.failures.set(['a: x', 'a: x']);
    draw();
    expect(failures()).toEqual(['a: x', 'a: x']);

    files.failures.set([]);
    draw();
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });
});
