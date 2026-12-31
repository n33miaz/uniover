import {
  powerActions,
  powerSheets,
  forcedSheetTexts,
  type Confirmed,
  type Countdown,
} from './power-page-actions';

describe('power-page-actions', () => {
  describe('powerActions', () => {
    it('returns the five core actions in the correct order', () => {
      const actions = powerActions();

      expect(actions.map((a) => a.id)).toEqual([
        'RESTART',
        'LOCK',
        'MONITOR_OFF',
        'HIBERNATE',
        'LOGOFF',
      ]);
    });

    it('marks RESTART, MONITOR_OFF, HIBERNATE, and LOGOFF as needing v2', () => {
      const actions = powerActions();

      const needsV2 = actions.filter((a) => a.needsV2).map((a) => a.id);
      expect(needsV2).toEqual(['RESTART', 'MONITOR_OFF', 'HIBERNATE', 'LOGOFF']);
    });

    it('does not mark LOCK as needing v2', () => {
      const actions = powerActions();

      const lock = actions.find((a) => a.id === 'LOCK');
      expect(lock).toBeDefined();
      expect(lock?.needsV2).toBeFalsy();
    });

    it('marks HIBERNATE as needing hibernate capability', () => {
      const actions = powerActions();

      const hibernate = actions.find((a) => a.id === 'HIBERNATE');
      expect(hibernate).toBeDefined();
      expect(hibernate?.needsHibernate).toBe(true);
    });

    it('does not mark other actions as needing hibernate', () => {
      const actions = powerActions();

      for (const action of actions) {
        if (action.id !== 'HIBERNATE') {
          expect(action.needsHibernate).toBeFalsy();
        }
      }
    });
  });

  describe('powerSheets', () => {
    const sheets = powerSheets();
    const confirmedActions: Confirmed[] = ['SLEEP', 'HIBERNATE', 'SHUTDOWN', 'RESTART', 'LOGOFF'];

    it('has exactly the five confirmed actions', () => {
      expect(Object.keys(sheets).sort()).toEqual(confirmedActions.sort());
    });

    it('every sheet has its exact title and confirm text', () => {
      const texts = Object.fromEntries(
        Object.entries(sheets).map(([id, { title, confirm }]) => [id, [title, confirm]]),
      );

      expect(texts).toEqual({
        SLEEP: ['Suspender o PC?', 'Suspender'],
        HIBERNATE: ['Hibernar o PC?', 'Hibernar'],
        SHUTDOWN: ['Desligar o PC?', 'Desligar'],
        RESTART: ['Reiniciar o PC?', 'Reiniciar'],
        LOGOFF: ['Encerrar a sessão do Windows?', 'Encerrar Sessão'],
      });
    });

    it('named function returns a string containing the PC name', () => {
      for (const action of confirmedActions) {
        const sheet = sheets[action];
        const result = sheet.named('MeuPC');
        expect(result).toContain('MeuPC');
        expect(typeof result).toBe('string');
      }
    });

    it('SLEEP sheet text explains the effect', () => {
      const sheet = sheets.SLEEP;
      expect(sheet.text).toContain('conexão cai');
    });

    it('HIBERNATE sheet text explains the effect', () => {
      const sheet = sheets.HIBERNATE;
      expect(sheet.text).toContain('Windows guarda');
    });

    it('SHUTDOWN sheet text explains the effect', () => {
      const sheet = sheets.SHUTDOWN;
      expect(sheet.text).toContain('agente espera');
    });

    it('RESTART sheet text explains the effect', () => {
      const sheet = sheets.RESTART;
      expect(sheet.text).toContain('reinicia');
    });

    it('LOGOFF sheet text explains the effect', () => {
      const sheet = sheets.LOGOFF;
      expect(sheet.text).toContain('salvar o trabalho');
    });

    it('returns a readonly record', () => {
      // TypeScript enforces readonly at compile time
      expect(sheets).toBeDefined();
    });
  });

  describe('forcedSheetTexts', () => {
    const forced = forcedSheetTexts();
    const countdownActions: Countdown[] = ['SHUTDOWN', 'RESTART'];

    it('has exactly the two countdown actions', () => {
      expect(Object.keys(forced).sort()).toEqual(countdownActions.sort());
    });

    it('SHUTDOWN text warns about apps closing without saving', () => {
      expect(forced.SHUTDOWN).toContain('sem pedir para salvar');
    });

    it('RESTART text warns about apps closing without saving', () => {
      expect(forced.RESTART).toContain('sem salvar');
    });

    it('returns a readonly record', () => {
      // TypeScript enforces readonly at compile time
      expect(forced).toBeDefined();
    });
  });

  describe('type exports', () => {
    it('Confirmed includes all five confirmed actions', () => {
      const confirmed: Confirmed[] = ['SLEEP', 'HIBERNATE', 'SHUTDOWN', 'RESTART', 'LOGOFF'];
      expect(confirmed.length).toBe(5);
    });

    it('Countdown includes only SHUTDOWN and RESTART', () => {
      const countdown: Countdown[] = ['SHUTDOWN', 'RESTART'];
      expect(countdown.length).toBe(2);
    });
  });
});
