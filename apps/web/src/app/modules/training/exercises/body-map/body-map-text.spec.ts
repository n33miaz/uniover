import { exercisesText, exercisesUnitText, weekSetsText } from './body-map-text';

describe('body map text', () => {
  describe('exercisesText', () => {
    it('formats zero exercises', () => {
      expect(exercisesText(0)).toBe('0 exercícios');
    });

    it('formats one exercise', () => {
      expect(exercisesText(1)).toBe('1 exercício');
    });

    it('formats multiple exercises', () => {
      expect(exercisesText(2)).toBe('2 exercícios');
      expect(exercisesText(41)).toBe('41 exercícios');
    });
  });

  describe('weekSetsText', () => {
    it('formats no sets this week', () => {
      expect(weekSetsText(0)).toBe('Nenhuma série nesta semana');
    });

    it('formats one set this week', () => {
      expect(weekSetsText(1)).toBe('1 série nesta semana');
    });

    it('formats multiple sets this week', () => {
      expect(weekSetsText(12)).toBe('12 séries nesta semana');
    });
  });

  describe('exercisesUnitText', () => {
    it('formats the singular unit for one exercise', () => {
      expect(exercisesUnitText(1)).toBe('exercício');
    });

    it('formats the plural unit for zero and multiple exercises', () => {
      expect(exercisesUnitText(0)).toBe('exercícios');
      expect(exercisesUnitText(5)).toBe('exercícios');
    });
  });
});
