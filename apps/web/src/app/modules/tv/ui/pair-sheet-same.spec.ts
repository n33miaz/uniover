import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import type { TvSummary } from '../data/tv-types';
import { makeTv } from '../tv-test-kit';
import { PairSameSheet } from './pair-sheet-same';

describe('PairSameSheet', () => {
  const nameOf = vi.fn<(tv: TvSummary) => string>();
  const tvs = signal<readonly TvSummary[] | null>(null);
  const tcl = (id: string, model: string) =>
    makeTv(id, { brand: 'TCL', model, standardName: `TCL ${id}` });

  const open = async (tv: TvSummary) => {
    const fixture = TestBed.createComponent(PairSameSheet);
    const answers: ('same' | 'other' | null)[] = [];
    fixture.componentInstance.answered.subscribe((answer) => answers.push(answer));
    fixture.componentRef.setInput('tv', tv);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    return {
      answers,
      dialog: root.querySelector('dialog')!,
      buttons: root.querySelectorAll('button'),
      text: () => root.querySelector('.text')!.textContent!.replace(/\s+/g, ' ').trim(),
    };
  };

  beforeEach(() => {
    nameOf.mockReset().mockReturnValue('');
    tvs.set(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvPrefs, useValue: { nameOf } },
        { provide: TvSelection, useValue: { tvs } },
      ],
    });
  });

  it('prefers the name chosen on this device over the nickname', async () => {
    nameOf.mockReturnValue('Quarto');
    const sheet = await open(makeTv('casa', { nickname: 'Sala' }));
    expect(sheet.text()).toContain('parece ser Quarto, que já está');
  });

  it('tells it apart from another TV of the same brand as the list does', async () => {
    const tv = tcl('a', 'C755');
    tvs.set([tv, tcl('b', 'P655')]);
    const sheet = await open(tv);
    expect(sheet.text()).toContain('TCL · C755');
  });

  it('names it by itself while the list of TVs is not there', async () => {
    const sheet = await open(tcl('a', 'C755'));
    expect(sheet.text()).toContain('parece ser TCL, que já está');
  });

  it('opens a modal labelled by its title and described by its text', async () => {
    const { dialog } = await open(makeTv('casa'));
    expect(dialog.open).toBe(true);
    const labelled = dialog.querySelector(`#${dialog.getAttribute('aria-labelledby')}`);
    const described = dialog.querySelector(`#${dialog.getAttribute('aria-describedby')}`);
    expect(labelled?.textContent?.trim()).toBe('É a mesma TV?');
    expect(described?.textContent).toContain('TV casa');
  });

  it('keeps the browser from closing the dialog by itself on cancel', async () => {
    const sheet = await open(makeTv('casa'));
    const cancel = new Event('cancel', { cancelable: true });
    sheet.dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(sheet.dialog.open).toBe(false);
    expect(sheet.answers).toEqual([null]);
  });

  it('answers only once when tapped again while leaving', async () => {
    const sheet = await open(makeTv('casa'));
    sheet.buttons[0].click();
    sheet.buttons[1].click();
    expect(sheet.answers).toEqual(['same']);
  });

  it('gives the focus back to whoever had it before opening', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const sheet = await open(makeTv('casa'));
    sheet.buttons[1].focus();
    sheet.buttons[1].click();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
