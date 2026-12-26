import type { LocalPhysicalAssessment } from '../../data/physical-assessments/physical-assessment';
import type { PhysicalAssessmentMeasure } from '../../data/physical-assessments/physical-assessment';
import { assessmentTitle, measurementText, measureLabel } from './assessment-format';

function measure(overrides: Partial<PhysicalAssessmentMeasure> = {}): PhysicalAssessmentMeasure {
  return {
    type: 'weight',
    reportedValue: 80,
    unit: 'kg',
    kind: 'measured',
    ...overrides,
  };
}

function assessment(overrides: Partial<LocalPhysicalAssessment> = {}): LocalPhysicalAssessment {
  return {
    id: 'assessment-a',
    assessedOn: '2026-10-08',
    origin: 'Clínica sintética',
    professional: 'Profissional sintético',
    measurements: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('assessment format', () => {
  describe('measureLabel', () => {
    it('returns the label of a known measure', () => {
      expect(measureLabel('weight')).toBe('Peso');
    });

    it('returns the type itself for an unknown measurement type', () => {
      expect(measureLabel('braco-dominante')).toBe('braco-dominante');
      expect(measureLabel('futura-medida-x')).toBe('futura-medida-x');
    });
  });

  describe('measurementText', () => {
    it('formats the reported value with its unit', () => {
      expect(measurementText(measure({ reportedValue: 82.4, unit: 'kg' }))).toBe('82.4 kg');
    });

    it('trims an empty unit instead of leaving a trailing space', () => {
      expect(measurementText(measure({ unit: '' }))).toBe('80');
    });

    it('preserves zero instead of dropping it', () => {
      expect(measurementText(measure({ reportedValue: 0, unit: 'kg' }))).toBe('0 kg');
    });

    it('preserves a zero written as text', () => {
      expect(measurementText(measure({ reportedValue: '00', unit: '%' }))).toBe('00 %');
    });
  });

  describe('assessmentTitle', () => {
    // A zone behind UTC, so that formatting in local time would show the previous day.
    beforeEach(() => {
      vi.stubEnv('TZ', 'America/Sao_Paulo');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('renders the calendar date in pt-BR without local timezone drift', () => {
      expect(assessmentTitle(assessment({ assessedOn: '2026-10-08' }))).toBe('08 de outubro de 2026');
    });

    it('keeps the first day of the year instead of shifting to the previous day', () => {
      expect(assessmentTitle(assessment({ assessedOn: '2026-01-01' }))).toBe('01 de janeiro de 2026');
    });
  });
});
