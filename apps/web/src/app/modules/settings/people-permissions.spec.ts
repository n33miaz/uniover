import {
  CATALOG,
  TRAINING_ONLY,
  TV_ACTIONS,
  COMPLETE_ACCESS,
  TV_CONTROL_ONLY,
  TV_PICKER_ACTIONS,
  applyModel,
  hasModule,
  modelLabel,
  modelOf,
  normalizePermissions,
  permissionOptionLabel,
  permissionSummary,
  samePermissions,
  togglePermission,
} from './people-permissions';
import { permissionLabels } from './settings-titles';

describe('people permissions', () => {
  describe('the catalog and the ready-made models', () => {
    it('keeps the order the API sends them in', () => {
      expect(CATALOG).toEqual([
        'module:tv',
        'tv:control',
        'tv:power',
        'tv:launch',
        'tv:edit-shortcuts',
        'tv:history',
        'module:training',
        'module:shopping',
        'module:pc',
        'pc:screen',
        'pc:files',
        'module:climate',
        'module:vacuum',
      ]);
    });

    it('no ready model turns on Ar or Aspirador', () => {
      for (const model of [COMPLETE_ACCESS, TV_CONTROL_ONLY, TRAINING_ONLY]) {
        expect(model).not.toContain('module:climate');
        expect(model).not.toContain('module:vacuum');
      }
    });

    it('"only control the TV" is what the API grants an invite without a list: the whole TV but editing shortcuts', () => {
      expect(TV_CONTROL_ONLY).toEqual([
        'module:tv',
        'tv:control',
        'tv:power',
        'tv:launch',
        'tv:history',
      ]);
      expect(TV_CONTROL_ONLY).not.toContain('tv:edit-shortcuts');
      expect(TV_CONTROL_ONLY).not.toContain('module:training');
    });

    it('"only the Training" is the module and nothing of the TV', () => {
      expect(TRAINING_ONLY).toEqual(['module:training']);
    });
  });

  describe('toggling a switch', () => {
    it('turning on any TV action also turns on "see the TV"', () => {
      for (const action of TV_ACTIONS) {
        expect(togglePermission([], action, true)).toEqual(['module:tv', action]);
      }
    });

    it('turning on "see the TV" alone grants only the module', () => {
      expect(togglePermission([], 'module:tv', true)).toEqual(['module:tv']);
    });

    it('turning off "see the TV" turns off every TV action and leaves the Training alone', () => {
      expect(togglePermission([...TV_CONTROL_ONLY, 'module:training'], 'module:tv', false)).toEqual(
        ['module:training'],
      );
    });

    it('turning on "see the PC screen" also turns on the PC control', () => {
      expect(togglePermission(['module:tv'], 'pc:screen', true)).toEqual([
        'module:tv',
        'module:pc',
        'pc:screen',
      ]);
    });

    it('turning off the PC control turns off the PC screen, and turning off the screen keeps the control', () => {
      expect(togglePermission(['module:pc', 'pc:screen'], 'module:pc', false)).toEqual([]);
      expect(togglePermission(['module:pc', 'pc:screen'], 'pc:screen', false)).toEqual([
        'module:pc',
      ]);
    });

    it('turning on "exchange files with the PC" also turns on the PC control, and nothing else', () => {
      expect(togglePermission(['module:tv'], 'pc:files', true)).toEqual([
        'module:tv',
        'module:pc',
        'pc:files',
      ]);
    });

    it('turning off the PC control turns off the files, and turning off the files keeps the rest', () => {
      const pc = ['module:pc', 'pc:screen', 'pc:files'];
      expect(togglePermission(pc, 'module:pc', false)).toEqual([]);
      expect(togglePermission(pc, 'pc:files', false)).toEqual(['module:pc', 'pc:screen']);
      expect(togglePermission(pc, 'pc:screen', false)).toEqual(['module:pc', 'pc:files']);
    });

    it('turning off one TV action keeps the module and the others', () => {
      expect(togglePermission(TV_CONTROL_ONLY, 'tv:power', false)).toEqual([
        'module:tv',
        'tv:control',
        'tv:launch',
        'tv:history',
      ]);
    });

    it('always answers in the catalog order, whatever order things were turned on', () => {
      const first = togglePermission([], 'tv:history', true);
      const second = togglePermission(first, 'module:training', true);
      expect(togglePermission(second, 'tv:control', true)).toEqual([
        'module:tv',
        'tv:control',
        'tv:history',
        'module:training',
      ]);
    });

    it('never refuses a flip: turning the last module off leaves an empty list', () => {
      expect(togglePermission(['module:training'], 'module:training', false)).toEqual([]);
    });
  });

  describe('comparing and recognizing', () => {
    it('compares lists without looking at the order or at repeats', () => {
      expect(samePermissions(['tv:power', 'module:tv'], ['module:tv', 'tv:power'])).toBe(true);
      expect(samePermissions(['module:tv', 'module:tv'], ['module:tv'])).toBe(true);
      expect(samePermissions(['module:tv'], ['module:tv', 'tv:power'])).toBe(false);
      expect(samePermissions([], [])).toBe(true);
    });

    it('needs at least one module to give any access', () => {
      expect(hasModule([])).toBe(false);
      expect(hasModule(['tv:control'])).toBe(false);
      expect(hasModule(['module:tv'])).toBe(true);
      expect(hasModule(['module:training'])).toBe(true);
      expect(hasModule(['module:shopping'])).toBe(true);
      expect(hasModule(['module:pc'])).toBe(true);
      expect(hasModule(['module:climate'])).toBe(true);
      expect(hasModule(['module:vacuum'])).toBe(true);
    });

    it('names the model a list matches, and calls anything else custom', () => {
      expect(modelOf(TV_CONTROL_ONLY)).toBe('tv-control');
      expect(modelOf([...TV_CONTROL_ONLY].reverse())).toBe('tv-control');
      expect(modelOf(['module:training'])).toBe('training');
      expect(modelOf([...TV_CONTROL_ONLY, 'tv:edit-shortcuts'])).toBe('custom');
      expect(modelOf([...TV_CONTROL_ONLY, 'module:training'])).toBe('custom');
      expect(modelOf([])).toBe('custom');
    });

    it('does not let a permission the screen cannot name hide the model', () => {
      expect(modelOf([...TV_CONTROL_ONLY, 'module:audit'])).toBe('tv-control');
    });
  });

  describe('applying a model', () => {
    it('the complete model opens every module and action a screen offers, without the legacy history', () => {
      expect(applyModel(['module:training'], 'complete')).toEqual(COMPLETE_ACCESS);
      expect(COMPLETE_ACCESS).toEqual(
        CATALOG.filter((item) => !['tv:history', 'module:climate', 'module:vacuum'].includes(item)),
      );
      expect(modelOf(COMPLETE_ACCESS)).toBe('complete');
      expect(modelOf(CATALOG)).toBe('complete');
    });

    it('"complete" keeps Ar and Aspirador as they were, and is complete with or without them', () => {
      expect(applyModel(['module:training', 'module:climate'], 'complete')).toEqual([
        ...COMPLETE_ACCESS,
        'module:climate',
      ]);
      const both = applyModel(['module:vacuum', 'module:climate'], 'complete');
      expect(both).toEqual([...COMPLETE_ACCESS, 'module:climate', 'module:vacuum']);
      expect(modelOf(both)).toBe('complete');
    });

    it('"only TV" and "only Treino" turn off Ar and Aspirador, which make the list custom', () => {
      const both = ['module:climate', 'module:vacuum'];
      expect(applyModel(both, 'tv-control')).toEqual(TV_CONTROL_ONLY);
      expect(applyModel(both, 'training')).toEqual(TRAINING_ONLY);
      expect(modelOf([...TV_CONTROL_ONLY, 'module:climate'])).toBe('custom');
      expect(modelOf([...TRAINING_ONLY, 'module:vacuum'])).toBe('custom');
    });

    it('a complete list saved before the PC files existed keeps what it has and is no longer complete', () => {
      const before = COMPLETE_ACCESS.filter((item) => item !== 'pc:files');
      expect(COMPLETE_ACCESS).toContain('pc:files');
      expect(normalizePermissions(before)).toEqual(before);
      expect(modelOf(before)).toBe('custom');
    });

    it('replaces what the screen knows with the model', () => {
      expect(applyModel(['module:training'], 'tv-control')).toEqual(TV_CONTROL_ONLY);
      expect(applyModel(TV_CONTROL_ONLY, 'training')).toEqual(TRAINING_ONLY);
    });

    it('keeps a permission the screen cannot name, so editing never takes it away by accident', () => {
      expect(applyModel(['module:training', 'module:audit'], 'tv-control')).toEqual([
        ...TV_CONTROL_ONLY,
        'module:audit',
      ]);
      expect(normalizePermissions(['module:audit', 'tv:power', 'module:tv'])).toEqual([
        'module:tv',
        'tv:power',
        'module:audit',
      ]);
    });
  });

  describe('the legacy history permission, which only the administrator uses', () => {
    it('is never offered, named or summarized, but is kept when a list carries it', () => {
      expect(TV_PICKER_ACTIONS).not.toContain('tv:history');
      expect(permissionSummary(['module:tv', 'tv:history'])).toBe('Ver a TV');
      expect(permissionLabels(['module:tv', 'tv:control', 'tv:history'])).toEqual([
        'Controlar a TV',
      ]);
      expect(normalizePermissions(['tv:history', 'module:tv'])).toEqual([
        'module:tv',
        'tv:history',
      ]);
    });

    it('does not change which ready-made model a list is, with or without it', () => {
      const withoutHistory = TV_CONTROL_ONLY.filter((permission) => permission !== 'tv:history');
      expect(modelOf(TV_CONTROL_ONLY)).toBe('tv-control');
      expect(modelOf(withoutHistory)).toBe('tv-control');
    });
  });

  describe('the one-line summary, with the same phrases as the Profile', () => {
    it('summarizes the control-only model', () => {
      expect(permissionSummary(TV_CONTROL_ONLY)).toBe(
        'Controlar a TV · Desligar a TV · Abrir apps',
      );
    });

    it('summarizes the Training', () => {
      expect(permissionSummary(TRAINING_ONLY)).toBe('Usar o Treino');
    });

    it('says only "see the TV" when that is all there is', () => {
      expect(permissionSummary(['module:tv'])).toBe('Ver a TV');
      expect(permissionSummary(['module:pc'])).toBe('Controlar o PC');
      expect(permissionSummary(['module:shopping'])).toBe('Usar as Compras');
      expect(permissionSummary(['module:training', 'module:pc'])).toBe(
        'Usar o Treino · Controlar o PC',
      );
    });

    it('names the PC screen next to the PC control, never as an additional permission', () => {
      expect(permissionSummary(['module:pc', 'pc:screen'])).toBe(
        'Controlar o PC · Ver a tela do PC',
      );
    });

    it('names the PC files next to the PC control, never as an additional permission', () => {
      expect(permissionSummary(['module:pc', 'pc:files'])).toBe(
        'Controlar o PC · Trocar arquivos com o PC',
      );
    });

    it('names Ar and Aspirador, never as an additional permission', () => {
      expect(permissionSummary(['module:climate', 'module:vacuum'])).toBe(
        'Usar o Ar · Usar o Aspirador',
      );
    });

    it('lists the TV and the Training together', () => {
      expect(permissionSummary(['module:tv', 'tv:edit-shortcuts', 'module:training'])).toBe(
        'Editar atalhos · Usar o Treino',
      );
    });

    it('says what to do when nothing is on, instead of an empty line', () => {
      expect(permissionSummary([])).toContain('Ligue ao menos um módulo');
    });

    it('never shows a technical identifier', () => {
      expect(permissionSummary([...CATALOG, 'module:audit'])).not.toMatch(/module:|tv:/);
    });
  });

  describe('the texts of the switches and the models', () => {
    it('gives every permission of the catalog a plain phrase', () => {
      // A permissão legada do histórico não tem frase: nenhuma tela a oferece.
      for (const permission of CATALOG.filter((item) => item !== 'tv:history')) {
        expect(permissionOptionLabel(permission)).not.toBe(permission);
        expect(permissionOptionLabel(permission)).not.toMatch(/:/);
      }
      expect(permissionOptionLabel('module:pc')).toBe('Controlar o PC');
      expect(permissionOptionLabel('pc:screen')).toBe('Ver a tela do PC');
      expect(permissionOptionLabel('pc:files')).toBe('Trocar arquivos com o PC');
      expect(permissionOptionLabel('module:climate')).toBe('Usar o Ar');
      expect(permissionOptionLabel('module:vacuum')).toBe('Usar o Aspirador');
      expect(permissionOptionLabel('module:shopping')).toBe('Usar as Compras');
      expect(permissionOptionLabel('tv:control')).toBe('Usar o controle e o teclado');
      expect(permissionOptionLabel('tv:launch')).toBe('Abrir apps e atualizar a lista');
      expect(permissionOptionLabel('tv:edit-shortcuts')).toBe('Editar e reordenar atalhos');
    });

    it('names the models', () => {
      expect(modelLabel('complete')).toBe('Acesso completo');
      expect(modelLabel('tv-control')).toBe('Só controlar a TV');
      expect(modelLabel('training')).toBe('Só o Treino');
      expect(modelLabel('custom')).toBe('Personalizado');
    });
  });
});
