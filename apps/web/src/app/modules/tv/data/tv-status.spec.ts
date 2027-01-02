import { TvStatus } from './tv-store';
import {
  TvIndicator,
  TvPhase,
  WATCHDOG_REPAIR_FAILED,
  deriveIndicator,
  indicatorPhase,
  indicatorText,
  statusLabel,
} from './tv-status';

const ALL: TvStatus[] = [
  'hot',
  'hibernating',
  'tv-waking',
  'agent-off',
  'unconfigured',
  'not-paired',
  'offline',
  'loading',
  'unresponsive',
  'pc-off',
  'tv-unreachable',
  'permission-needed',
];

const INDICATORS: TvIndicator[] = [
  'connected',
  'sleeping',
  'connecting',
  'waking',
  'unresponsive',
  'tv-off',
  'tv-unreachable',
  'permission-needed',
  'agent-off',
  'pc-off',
  'not-configured',
  'not-paired',
  'offline',
  'repair-failed',
];

describe('statusLabel', () => {
  it('says "controle dormindo" when hibernating, never "TV desligada"', () => {
    expect(statusLabel('hibernating')).toBe('controle dormindo');
    expect(statusLabel('hibernating')).not.toMatch(/desligada/i);
  });

  it('says "computador desligado" when the agent is down (it is not the TV)', () => {
    expect(statusLabel('agent-off')).toBe('computador desligado');
  });

  it('names the other states', () => {
    expect(statusLabel('hot')).toBe('conectada');
    expect(statusLabel('offline')).toBe('sem rede');
    expect(statusLabel('unconfigured')).toBe('sem computador configurado');
    expect(statusLabel('not-paired')).toBe('TV não pareada');
    expect(statusLabel('loading')).toBe('reconectando…');
    expect(statusLabel('pc-off')).toBe('PC desligado');
    expect(statusLabel('unresponsive')).toBe('sem resposta');
  });

  it('says the TV is waking up, which is not an error', () => {
    expect(statusLabel('tv-waking')).toBe('TV ligando…');
  });

  it('no label says the TV is switched off', () => {
    for (const status of ALL) expect(statusLabel(status)).not.toMatch(/tv desligada/i);
  });
});

describe('deriveIndicator', () => {
  it.each<[TvStatus, TvIndicator]>([
    ['hot', 'connected'],
    ['hibernating', 'sleeping'],
    ['loading', 'connecting'],
    ['tv-waking', 'waking'],
    ['unresponsive', 'unresponsive'],
    ['pc-off', 'pc-off'],
    ['agent-off', 'agent-off'],
    ['unconfigured', 'not-configured'],
    ['not-paired', 'not-paired'],
    ['offline', 'offline'],
    ['tv-off', 'tv-off'],
    ['tv-unreachable', 'tv-unreachable'],
    ['permission-needed', 'permission-needed'],
  ])('%s becomes %s when the watchdog has nothing to say', (status, expected) => {
    expect(deriveIndicator(status, null)).toBe(expected);
  });

  it('a failed repair is "attention" while the remote looks up (connected or asleep)', () => {
    expect(deriveIndicator('hot', WATCHDOG_REPAIR_FAILED)).toBe('repair-failed');
    expect(deriveIndicator('hibernating', WATCHDOG_REPAIR_FAILED)).toBe('repair-failed');
  });

  it('a failed repair does not hide the bigger problems (no network, no agent, PC off, not sure yet)', () => {
    expect(deriveIndicator('offline', WATCHDOG_REPAIR_FAILED)).toBe('offline');
    expect(deriveIndicator('agent-off', WATCHDOG_REPAIR_FAILED)).toBe('agent-off');
    expect(deriveIndicator('pc-off', WATCHDOG_REPAIR_FAILED)).toBe('pc-off');
    expect(deriveIndicator('loading', WATCHDOG_REPAIR_FAILED)).toBe('connecting');
    expect(deriveIndicator('tv-waking', WATCHDOG_REPAIR_FAILED)).toBe('waking');
  });

  it('other watchdog news (repaired, recovered) do not raise attention', () => {
    expect(deriveIndicator('hot', 'repaired')).toBe('connected');
    expect(deriveIndicator('hot', 'recovered')).toBe('connected');
  });
});

describe('indicatorPhase', () => {
  it('gives each visual phase to the states, one distinct shape per phase', () => {
    const phases = Object.fromEntries(
      INDICATORS.map((indicator) => [indicator, indicatorPhase(indicator)]),
    ) as Record<TvIndicator, TvPhase>;
    expect(phases).toEqual({
      connected: 'connected',
      sleeping: 'sleeping',
      connecting: 'connecting',
      waking: 'connecting',
      unresponsive: 'no-reply',
      'tv-off': 'no-reply',
      'tv-unreachable': 'no-reply',
      'permission-needed': 'attention',
      'agent-off': 'agent-off',
      'pc-off': 'pc-off',
      'not-configured': 'attention',
      'not-paired': 'attention',
      offline: 'offline',
      'repair-failed': 'attention',
    });
    expect(new Set(Object.values(phases)).size).toBe(8);
  });
});

describe('indicatorText', () => {
  it('says that the TV is off, and turns it on only where that works', () => {
    expect(statusLabel('tv-off')).toBe('TV desligada');
    expect(indicatorText('tv-off', 5)).toMatchObject({
      title: 'TV desligada',
      action: 'wake',
      actionLabel: 'Ligar a TV',
    });
    expect(indicatorText('tv-off', 5, true, null, false).action).toBe('retry');
    expect(indicatorText('tv-off', 5, false).action).toBe('retry');
  });

  it('names every state in plain language, with a sentence and no empty text', () => {
    for (const indicator of INDICATORS) {
      const text = indicatorText(indicator, 5);
      expect(text.title.length, indicator).toBeGreaterThan(2);
      expect(text.meaning.length, indicator).toBeGreaterThan(20);
    }
  });

  it('says the TV is waking, with no action and no alarm: the tap waits for the TV', () => {
    const text = indicatorText('waking', 5);
    expect(text.title).toBe('TV ligando…');
    expect(text.meaning).toMatch(/espera/i);
    expect(text.action).toBeNull();
    expect(indicatorText('waking', 5, false).meaning).not.toMatch(/toque/i);
  });

  it('offers to wake the remote when it sleeps and says the TV itself is untouched', () => {
    const text = indicatorText('sleeping', 5);
    expect(text.title).toBe('Dormindo');
    expect(text.action).toBe('wake');
    expect(text.actionLabel).toBe('Acordar o controle');
    expect(text.meaning).not.toMatch(/tv desligada/i);
  });

  it('offers "Tentar de Novo" when the agent or the PC is off, nothing answered, or it is not configured', () => {
    for (const indicator of [
      'agent-off',
      'pc-off',
      'unresponsive',
      'not-configured',
      'repair-failed',
    ] as const) {
      const text = indicatorText(indicator, 5);
      expect(text.action, indicator).toBe('retry');
      expect(text.actionLabel, indicator).toBe('Tentar de Novo');
    }
  });

  it('has no action when nothing can be done from here (connected, still connecting, no network)', () => {
    for (const indicator of ['connected', 'connecting', 'offline', 'not-paired'] as const) {
      expect(indicatorText(indicator, 5).action, indicator).toBeNull();
    }
  });

  it('says "Reconectando…" while it is not sure yet, and that the buttons already work', () => {
    const text = indicatorText('connecting', 5);
    expect(text.title).toBe('Reconectando…');
    expect(text.meaning).toContain('Os botões já funcionam');
    expect(indicatorText('unresponsive', 5).title).toBe('Sem Resposta');
  });

  it('says how long until the connected remote goes to sleep, from the configuration', () => {
    expect(indicatorText('connected', 5).meaning).toContain('5 min');
    expect(indicatorText('connected', 9).meaning).toContain('9 min');
  });

  describe('for who cannot control the TV (only watches it)', () => {
    it('never tells to tap, to wake it up or to use buttons, which that person does not have', () => {
      for (const indicator of INDICATORS) {
        const text = indicatorText(indicator, 5, false);
        expect(text.meaning, indicator).not.toMatch(/toque|botões|botão|acord/i);
        expect(text.meaning.length, indicator).toBeGreaterThan(20);
      }
    });

    it('still says what the state is, and how long until the connected remote sleeps', () => {
      expect(indicatorText('sleeping', 5, false).title).toBe('Dormindo');
      expect(indicatorText('sleeping', 5, false).meaning).toBe(
        'Só o controle está dormindo para poupar a TV; ela continua como estava.',
      );
      expect(indicatorText('connected', 9, false).meaning).toBe(
        'O controle está falando com a TV. Depois de 9 min sem uso ele dorme sozinho.',
      );
    });

    it('keeps the full text for who controls (the default), tap included', () => {
      expect(indicatorText('sleeping', 5).meaning).toContain('O primeiro toque acorda.');
      expect(indicatorText('sleeping', 5, true).meaning).toContain('O primeiro toque acorda.');
      expect(indicatorText('connected', 5).meaning).toContain('acorda no primeiro toque');
      expect(indicatorText('connecting', 5).meaning).toContain('Os botões já funcionam');
    });
  });

  it('lists the three known problems of the TV remote service when the repair gives up', () => {
    const { hints } = indicatorText('repair-failed', 5);
    expect(hints.map((hint) => hint.title)).toEqual([
      'Serviço Desatualizado',
      'Serviços Parados',
      'Caixa de TV',
    ]);
    expect(hints[0].body).toContain('Android TV Remote Service');
    expect(hints[0].body).toContain('reinicie a TV');
    expect(hints[1].body).toContain('reinicie a TV');
    expect(hints[2].body).toContain('caixas');
    for (const hint of hints) expect(hint.body.length).toBeLessThan(110);
  });

  it('lists nothing for the other states', () => {
    for (const indicator of INDICATORS.filter(
      (item) => item !== 'repair-failed' && item !== 'tv-unreachable',
    )) {
      expect(indicatorText(indicator, 5).hints, indicator).toEqual([]);
    }
  });

  it('never says the TV is switched off, but when it is', () => {
    for (const indicator of INDICATORS.filter((item) => item !== 'tv-off')) {
      const text = indicatorText(indicator, 5);
      expect(`${text.title} ${text.meaning}`, indicator).not.toMatch(/tv desligada/i);
    }
  });
});

describe('the PC that cannot reach the TV', () => {
  it('is its own state, never "computador desligado", with a short label', () => {
    expect(statusLabel('tv-unreachable')).toBe('TV fora de alcance');
    expect(deriveIndicator('tv-unreachable', WATCHDOG_REPAIR_FAILED)).toBe('tv-unreachable');
  });

  it('says it plainly and offers a one-tap search for the TV', () => {
    const text = indicatorText('tv-unreachable', 5);
    expect(text.title).toBe('TV Fora de Alcance');
    expect(text.meaning).toContain('A TV está desligada ou fora de alcance.');
    expect(`${text.title} ${text.meaning}`).not.toMatch(/(PC|computador) não|não consegue/i);
    expect(text.action).toBe('retry');
    expect(text.actionLabel).toBe('Procurar a TV');
  });

  it('lists the causes, the most common first, in short sentences', () => {
    const { hints } = indicatorText('tv-unreachable', 5);
    expect(hints.map((hint) => hint.title)).toEqual([
      'A TV Está Ligada?',
      'Outra Rede',
      'Roteador Desligado',
      'A TV Saiu da Rede',
    ]);
    for (const hint of hints) expect(hint.body.length).toBeLessThan(110);
  });

  it('gives the physical step when the TV left for a network the PC is not on', () => {
    const { hints } = indicatorText('tv-unreachable', 5);
    expect(hints.find((hint) => hint.title === 'Roteador Desligado')?.body).toContain(
      'Ligue o roteador',
    );
    expect(hints.find((hint) => hint.title === 'A TV Saiu da Rede')?.body).toContain(
      'Configurações > Rede',
    );
  });
});

describe('indicatorText with a known offline instant', () => {
  it('names the PC and since when, in the title, only for the confirmed PC-off state', () => {
    const text = indicatorText('pc-off', 5, true, 'PC Desligado desde 28/10 19:24');
    expect(text.title).toBe('PC Desligado desde 28/10 19:24');
    expect(indicatorText('pc-off', 5).title).toBe('PC Desligado');
    // O agente fora sem o "desde quando" segue como era antes.
    expect(indicatorText('agent-off', 5, true, 'PC Desligado desde 28/10 19:24').title).toBe(
      'Computador desligado',
    );
  });
});
