/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { actionLabel } from './step-up-dialog';

/** Lidas do código da própria API: uma ação nova lá sem nome aqui derruba o teste. */
const API_SOURCE = resolve(process.cwd(), '../api/src');

/** Os `const string` das classes que só listam ações e, fora delas, os de nome `...StepUpAction`. */
function declaredActions(source: string): string[] {
  const inClasses = Array.from(
    source.matchAll(/class (?:\w*StepUpActions|TvPairingActions)\b[\s\S]*?^\}/gm),
    (match) => match[0],
  ).flatMap((body) => Array.from(body.matchAll(/const string \w+ = "([^"]+)"/g), (m) => m[1]));
  const named = Array.from(
    source.matchAll(/const string \w*StepUpAction = "([^"]+)"/g),
    (match) => match[1],
  );
  return [...inClasses, ...named];
}

const ACTIONS = [
  ...new Set(
    readdirSync(API_SOURCE, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.cs') && !/[\\/](bin|obj)[\\/]/.test(file))
      .flatMap((file) => declaredActions(readFileSync(join(API_SOURCE, file), 'utf8'))),
  ),
].sort();

describe('names of the actions the API declares', () => {
  it('finds the declarations in every place the API keeps them', () => {
    expect(ACTIONS).toEqual(
      expect.arrayContaining([
        'devices.agent-maintenance',
        'devices.pair-self',
        'devices.pc-power',
        'devices.pc-unlock',
        'identity.passkey-remove',
        'tv.bind-agent',
      ]),
    );
  });

  it.each(ACTIONS)('has a name for %s', (action) => {
    expect(actionLabel(action)).not.toBe(actionLabel(null));
  });
});
