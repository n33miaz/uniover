import { TestBed } from '@angular/core/testing';
import type { WeekSummary } from '../progress/progress-repository';
import { setupTraining } from '../sync/training-test-kit';
import { ExportDelivery } from './export-delivery';
import { ExportService } from './export-service';

function setup() {
  const training = setupTraining();
  TestBed.configureTestingModule({
    // O texto do resumo não entrega nada; o stub mantém a entrega real fora do teste.
    providers: [{ provide: ExportDelivery, useValue: {} }],
  });
  // Sem sessão a fila não envia (e só se pausa depois de configurar o módulo de teste).
  training.pause();
  return { service: TestBed.inject(ExportService) };
}

describe('ExportService', () => {
  describe('weekSummaryText', () => {
    const summary = (overrides: Partial<WeekSummary> = {}): WeekSummary => ({
      week: { start: 0, end: 1, startKey: '2026-10-12', endKey: '2026-10-18' },
      sessions: 3,
      workingSets: 54,
      volumeKg: 20673.5,
      volume: {
        total: 54,
        byGroup: { chest: 10, back: 12, legs: 12, shoulders: 8, arms: 12, core: 0 },
        byMuscle: {},
        unclassified: 0,
      },
      records: [
        { exerciseId: 'supino', exerciseName: 'Supino reto', kinds: ['maxWeight', 'oneRepMax'] },
        { exerciseId: 'remada', exerciseName: 'Remada', kinds: ['maxWeight'] },
      ],
      ...overrides,
    });

    it('tells the sessions against the goal, the sets, the volume and the records, in Portuguese', () => {
      const t = setup();

      expect(t.service.weekSummaryText(summary(), 3).split('\n')).toEqual([
        'Treino: resumo da semana de 12/10 a 18/10',
        'Treinos: 3 de 3 (meta)',
        'Séries de trabalho: 54',
        'Volume: 20.673,5 kg',
        'Recordes: Supino reto (carga máxima, 1RM estimado); Remada (carga máxima)',
      ]);
    });

    it('leaves the goal out when there is none, and says so when there is no record', () => {
      const t = setup();

      const lines = t.service.weekSummaryText(summary({ records: [] })).split('\n');

      expect(lines[1]).toBe('Treinos: 3');
      expect(lines[4]).toBe('Recordes: nenhum nesta semana');
    });
  });
});
