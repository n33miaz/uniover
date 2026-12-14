import { TestBed } from '@angular/core/testing';
import { LiveScreenWork } from './live-screen-work';
import { UnsavedWork } from './unsaved-work';

describe('LiveScreenWork', () => {
  let unsaved: UnsavedWork;

  beforeEach(() => {
    TestBed.inject(LiveScreenWork).start();
    unsaved = TestBed.inject(UnsavedWork);
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('starts clean', () => {
    expect(unsaved.reasons()).toEqual([]);
  });

  it('holds automatic reloads while a field the person edited is on screen with text', () => {
    const field = document.createElement('input');
    document.body.append(field);
    typeInto(field, 'texto');
    expect(unsaved.reasons()).toEqual(['live']);
    expect(unsaved.needsConfirmation()).toBe(false);

    typeInto(field, '');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('lets go when the edited field leaves the page', () => {
    const area = document.createElement('textarea');
    document.body.append(area);
    typeInto(area, 'rascunho');
    expect(unsaved.hasUnsaved()).toBe(true);
    area.remove();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('ignores a field the person did not edit (a value set by the app) and non-text inputs', () => {
    const prefilled = document.createElement('input');
    prefilled.value = 'do app';
    const box = document.createElement('input');
    box.type = 'checkbox';
    document.body.append(prefilled, box);
    typeInto(box, 'on');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('holds automatic reloads while an editable region the person typed in still has text', () => {
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    document.body.append(editor);
    editor.textContent = 'rascunho';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    expect(unsaved.reasons()).toEqual(['live']);

    editor.textContent = '';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('ignores a region marked as not editable', () => {
    const region = document.createElement('div');
    region.setAttribute('contenteditable', 'false');
    document.body.append(region);
    region.textContent = 'texto';
    region.dispatchEvent(new Event('input', { bubbles: true }));
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('holds automatic reloads while a dropdown the person changed is on screen', () => {
    const select = document.createElement('select');
    for (const value of ['a', 'b']) {
      const option = document.createElement('option');
      option.value = value;
      select.append(option);
    }
    document.body.append(select);
    expect(unsaved.hasUnsaved()).toBe(false);
    select.value = 'b';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(unsaved.reasons()).toEqual(['live']);
    select.remove();
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('holds automatic reloads while a date field the person filled is on screen', () => {
    const field = document.createElement('input');
    field.type = 'date';
    document.body.append(field);
    typeInto(field, '2026-12-14');
    expect(unsaved.reasons()).toEqual(['live']);
  });

  it('holds automatic reloads while a prefilled field the person erased is on screen', () => {
    const field = document.createElement('input');
    field.value = 'nome salvo';
    document.body.append(field);
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    typeInto(field, '');
    expect(unsaved.reasons()).toEqual(['live']);

    typeInto(field, 'nome salvo');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('holds automatic reloads while a file the person picked is on screen', () => {
    const field = document.createElement('input');
    field.type = 'file';
    document.body.append(field);
    const picked = [new File(['x'], 'foto.jpg')];
    Object.defineProperty(field, 'files', { configurable: true, get: () => picked });
    field.dispatchEvent(new Event('change', { bubbles: true }));
    expect(unsaved.reasons()).toEqual(['live']);

    picked.length = 0;
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('ignores a field marked as kept elsewhere (the TV keyboard mirror)', () => {
    const field = document.createElement('input');
    field.setAttribute('data-live-work', 'off');
    document.body.append(field);
    typeInto(field, 'na TV');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('holds automatic reloads while a modal dialog is open', () => {
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    expect(unsaved.hasUnsaved()).toBe(false);
    dialog.setAttribute('open', '');
    expect(unsaved.reasons()).toEqual(['live']);
    dialog.removeAttribute('open');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('ignores a search box the person typed in (a search is not work to lose)', () => {
    const search = document.createElement('input');
    search.type = 'search';
    const searchbox = document.createElement('input');
    searchbox.setAttribute('role', 'searchbox');
    document.body.append(search, searchbox);
    typeInto(search, 'supino');
    typeInto(searchbox, 'filtro');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('lets go of the fields of a form once it is submitted, until the person edits them again', () => {
    const form = document.createElement('form');
    const field = document.createElement('input');
    form.append(field);
    document.body.append(form);
    typeInto(field, 'nome');
    expect(unsaved.reasons()).toEqual(['live']);

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(unsaved.hasUnsaved()).toBe(false);

    typeInto(field, 'nome novo');
    expect(unsaved.reasons()).toEqual(['live']);
  });

  it('does not count an open dialog whose content keeps its own work (the TV keyboard panel)', () => {
    const dialog = document.createElement('dialog');
    const field = document.createElement('input');
    field.setAttribute('data-live-work', 'off');
    dialog.append(field);
    document.body.append(dialog);
    dialog.setAttribute('open', '');
    typeInto(field, 'na TV');
    expect(unsaved.hasUnsaved()).toBe(false);
  });

  it('forgets edited fields that left the page without waiting for an update check', () => {
    const work = TestBed.inject(LiveScreenWork);
    const gone = document.createElement('input');
    const kept = document.createElement('input');
    document.body.append(gone, kept);
    typeInto(gone, 'a');
    gone.remove();
    typeInto(kept, 'b');
    expect(work['edited'].size).toBe(1);
  });
});
