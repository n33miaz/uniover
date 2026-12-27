import { TestBed } from '@angular/core/testing';
import type { TvSummary } from '../data/tv-types';
import { makeTv } from '../tv-test-kit';
import { PairLinkSheet } from './pair-sheet-link';

describe('PairLinkSheet', () => {
  const open = async (tvs: readonly TvSummary[]) => {
    const fixture = TestBed.createComponent(PairLinkSheet);
    const answers: (string | null)[] = [];
    fixture.componentInstance.answered.subscribe((answer) => answers.push(answer));
    fixture.componentRef.setInput('tvs', tvs);
    fixture.detectChanges();
    await fixture.whenStable();
    const root: HTMLElement = fixture.nativeElement;
    return {
      answers,
      dialog: root.querySelector('dialog')!,
      buttons: [...root.querySelectorAll('button')],
      names: () => [...root.querySelectorAll('.choices button')].map((b) => b.textContent!.trim()),
    };
  };
  const tcl = (id: string, model: string) =>
    makeTv(id, { brand: 'TCL', model, standardName: `TCL ${id}` });

  it('tells apart two TVs of the same brand', async () => {
    const sheet = await open([tcl('a', 'C755'), tcl('b', 'P655')]);
    expect(sheet.names()).toEqual(['TCL · C755', 'TCL · P655']);
  });

  it('answers with the id of the tapped TV, not of the first one', async () => {
    const sheet = await open([makeTv('casa'), makeTv('quarto')]);
    sheet.buttons[1].click();
    expect(sheet.answers).toEqual(['quarto']);
    expect(sheet.dialog.open).toBe(false);
  });

  it('offers only "another TV" when there is no TV to choose', async () => {
    const sheet = await open([]);
    expect(sheet.names()).toEqual([]);
    expect(sheet.buttons.map((b) => b.textContent!.trim())).toEqual(['É Outra TV']);
    sheet.buttons[0].click();
    expect(sheet.answers).toEqual([null]);
  });

  it('opens a modal labelled by its title and described by its text', async () => {
    const { dialog } = await open([makeTv('casa')]);
    expect(dialog.open).toBe(true);
    const labelled = dialog.querySelector(`#${dialog.getAttribute('aria-labelledby')}`);
    const described = dialog.querySelector(`#${dialog.getAttribute('aria-describedby')}`);
    expect(labelled?.textContent?.trim()).toBe('Esta TV já está na sua conta?');
    expect(described?.textContent).toContain('controlar a mesma TV');
  });

  it('keeps the browser from closing the dialog by itself on cancel', async () => {
    const sheet = await open([makeTv('casa')]);
    const cancel = new Event('cancel', { cancelable: true });
    sheet.dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(sheet.dialog.open).toBe(false);
    expect(sheet.answers).toEqual([null]);
  });

  it('answers only once when tapped again while leaving', async () => {
    const sheet = await open([makeTv('casa'), makeTv('quarto')]);
    sheet.buttons[0].click();
    sheet.buttons[1].click();
    expect(sheet.answers).toEqual(['casa']);
  });

  it('gives the focus back to whoever had it before opening', async () => {
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const sheet = await open([makeTv('casa')]);
    sheet.buttons[0].focus();
    sheet.buttons[0].click();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});
