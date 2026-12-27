import { TestBed } from '@angular/core/testing';
import { PcStore } from '../data/pc-store';
import { createFakePcStore } from '../pc-test-kit';
import { PcShortcutPanel } from './shortcut-panel';

describe('PcShortcutPanel', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<PcShortcutPanel>>;
  let root: HTMLElement;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [{ provide: PcStore, useValue: createFakePcStore() }],
    });
    fixture = TestBed.createComponent(PcShortcutPanel);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    localStorage.clear();
  });

  it('brings the title back when the pencil is turned off', () => {
    const pencil = root.querySelector<HTMLButtonElement>('button[aria-label="Editar fixados"]')!;
    const title = () => root.querySelector('h2')?.textContent?.trim();
    pencil.click();
    fixture.detectChanges();
    expect(title()).toBe('Toque para fixar');
    pencil.click();
    fixture.detectChanges();
    expect(title()).toBe('Atalhos');
  });

  it('keeps the header in view only where it can be closed', () => {
    const header = root.querySelector('header')!;
    expect(header.classList).not.toContain('sticky');
    fixture.componentRef.setInput('closable', true);
    fixture.detectChanges();
    expect(header.classList).toContain('sticky');
  });
});
