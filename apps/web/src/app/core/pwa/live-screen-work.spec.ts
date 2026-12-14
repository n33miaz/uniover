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

  it('holds automatic reloads while a modal dialog is open', () => {
    const dialog = document.createElement('dialog');
    document.body.append(dialog);
    expect(unsaved.hasUnsaved()).toBe(false);
    dialog.setAttribute('open', '');
    expect(unsaved.reasons()).toEqual(['live']);
    dialog.removeAttribute('open');
    expect(unsaved.hasUnsaved()).toBe(false);
  });
});
