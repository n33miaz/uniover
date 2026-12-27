import { SETTINGS_ROUTES } from '../../settings.routes';
import { settingsGroups } from './settings-entries';
import { permissionLabels, roleLabel } from './settings-titles';

// The phrase of each permission is covered in people-permissions.spec.ts and the roles in profile.page.spec.ts; this file
// holds the rest.

describe('the names of the settings screens', () => {
  const entries = settingsGroups({ role: 'owner', hasTours: true, canUse: () => true })
    .flatMap((group) => group.entries)
    .filter((entry) => entry.link.startsWith('/ajustes/'));

  it.each(entries.map((entry) => [entry.link, entry.title]))(
    'the screen at %s has the name the list gives it: %s',
    (link, title) => {
      const route = SETTINGS_ROUTES.find((found) => `/ajustes/${found.path}` === link);
      expect(route?.data?.['title']).toBe(title);
    },
  );
});

describe('roleLabel', () => {
  it('has no label while the role is unknown', () => {
    expect(roleLabel(null)).toBeNull();
  });
});

describe('permissionLabels', () => {
  it('says nothing without permissions', () => {
    expect(permissionLabels([])).toEqual([]);
  });

  it.each([
    ['tv:control', 'Controlar a TV'],
    ['tv:power', 'Desligar a TV'],
    ['tv:launch', 'Abrir apps'],
    ['tv:edit-shortcuts', 'Editar atalhos'],
  ])('does not repeat "Ver a TV" next to %s', (action, label) => {
    expect(permissionLabels(['module:tv', action])).toEqual([label]);
  });

  it('keeps the same order whatever order the permissions come in', () => {
    const permissions = ['module:tv', 'tv:control', 'tv:launch', 'module:training', 'module:pc'];
    const labels = ['Controlar a TV', 'Abrir apps', 'Usar o Treino', 'Controlar o PC'];
    expect(permissionLabels(permissions)).toEqual(labels);
    expect(permissionLabels([...permissions].reverse())).toEqual(labels);
  });

  it('joins every unknown permission in one last line', () => {
    expect(permissionLabels(['new:one', 'module:training', 'new:two'])).toEqual([
      'Usar o Treino',
      'Permissão adicional',
    ]);
  });
});
