import { TestBed } from '@angular/core/testing';
import { ModuleIcon } from '../../shared/usage/module-icon';
import { untilText } from '../../shared/ui/received-from';
import { FAMILY_MODULES, moduleName } from './family-words';

describe('the drawing of a module', () => {
  it.each(FAMILY_MODULES)('has one for %s', (module) => {
    const fixture = TestBed.createComponent(ModuleIcon);
    fixture.componentRef.setInput('module', module);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('path').length).toBeGreaterThan(0);
  });
});

describe('the name of a module', () => {
  it.each([
    ['module:tv', 'TVs'],
    ['module:vacuum', 'Aspirador'],
    ['module:videos', ''],
  ])('names %s as "%s"', (module, name) => {
    expect(moduleName(module)).toBe(name);
  });
});

describe('the words of an access', () => {
  // A Monday.
  const now = new Date(2026, 11, 28, 10);

  it.each([
    [new Date(2026, 11, 28, 18), 'Até hoje, 18h'],
    [new Date(2026, 11, 29, 18, 5), 'Até amanhã, 18h05'],
    [new Date(2026, 11, 29, 0), 'Até hoje, 23h59'],
    [new Date(2027, 0, 1, 9), 'Até sexta, 9h'],
    [new Date(2027, 0, 4, 0), 'Até domingo, 23h59'],
    [new Date(2027, 0, 31, 12), 'Até 31/01, 12h'],
    [new Date(2027, 11, 28, 12), 'Até 28/12/2027, 12h'],
    [new Date(2026, 11, 28, 10), 'O acesso acabou'],
  ])('writes %s as %s', (until, text) => {
    expect(untilText(until.toISOString(), now)).toBe(text);
  });
});
