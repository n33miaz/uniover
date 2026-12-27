/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PEOPLE_MANAGER_ACTIONS } from './guest-passkey-actions';

// A lista do convidado já é comparada com a da API em step-up-action-names.spec.ts.
describe('passkey actions of who administers people', () => {
  it('are the ones the API accepts from a people manager', () => {
    const source = readFileSync(
      resolve(
        process.cwd(),
        '../api/src/Modules/Identity/UniOver.Modules.Identity/Domain/StepUpActions.cs',
      ),
      'utf8',
    );
    const values = new Map(
      Array.from(source.matchAll(/const string (\w+) = "([^"]+)"/g), (m) => [m[1], m[2]]),
    );
    const names = /IsForPeopleManager\(string\? action\) => action is ([^;]+);/.exec(source)?.[1];
    const actions = (names ?? '').split(' or ').map((name) => values.get(name.trim()));

    expect([...PEOPLE_MANAGER_ACTIONS].sort()).toEqual(actions.sort());
  });
});
