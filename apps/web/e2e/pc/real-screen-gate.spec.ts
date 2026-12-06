import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  REAL_RTC_ENV,
  REAL_SCREEN_ENV,
  realRtcSkipReason,
  realScreenSkipReason,
} from './real-screen-gate';

// Garante que o ensaio que abre janela em tela cheia no desktop do anfitrião só roda com opt-in explícito.
// Não abre navegador nem processo: só confere a decisão de pular.

const base = {
  platform: 'win32' as NodeJS.Platform,
  browserName: 'chromium',
  agentPythonExists: true,
};

test.describe('gate do ensaio real da tela do PC', () => {
  test('sem a variável de opt-in o ensaio é pulado', () => {
    const reason = realScreenSkipReason({ ...base, env: {} });
    expect(reason).toContain(REAL_SCREEN_ENV);
  });

  test('valores diferentes de 1 não ligam o ensaio', () => {
    for (const value of ['', '0', 'true', 'yes', ' 1']) {
      expect(realScreenSkipReason({ ...base, env: { [REAL_SCREEN_ENV]: value } })).not.toBeNull();
    }
  });

  test('com a variável o ensaio roda quando o ambiente está pronto', () => {
    expect(realScreenSkipReason({ ...base, env: { [REAL_SCREEN_ENV]: '1' } })).toBeNull();
  });

  test('na CI o ensaio é pulado mesmo com a variável', () => {
    const env = { [REAL_SCREEN_ENV]: '1', CI: 'true' };
    expect(realScreenSkipReason({ ...base, env })).toContain('CI');
  });

  test('fora do Windows, no WebKit ou sem o Python do agente continua pulado', () => {
    const env = { [REAL_SCREEN_ENV]: '1' };
    expect(realScreenSkipReason({ ...base, env, platform: 'linux' })).not.toBeNull();
    expect(realScreenSkipReason({ ...base, env, browserName: 'webkit' })).not.toBeNull();
    expect(realScreenSkipReason({ ...base, env, agentPythonExists: false })).not.toBeNull();
  });

  test('o spec real usa o gate e nenhum script ou workflow liga a variável', () => {
    const spec = readFileSync(resolve(__dirname, 'pc-screen-real.spec.ts'), 'utf8');
    expect(spec).toContain('realScreenSkipReason(');
    expect(spec).not.toMatch(/process\.env\['UNIOVER_E2E_REAL_SCREEN'\]\s*!==/);

    const pkg = readFileSync(resolve(__dirname, '../../package.json'), 'utf8');
    expect(pkg).not.toContain(REAL_SCREEN_ENV);
    const workflows = resolve(__dirname, '../../../../.github/workflows');
    if (existsSync(workflows)) {
      for (const file of readdirSync(workflows)) {
        expect(readFileSync(resolve(workflows, file), 'utf8')).not.toContain(REAL_SCREEN_ENV);
      }
    }
  });
});

test.describe('gate do ensaio real do canal direto', () => {
  const ready = { browserName: 'chromium', agentPythonExists: true };

  test('só roda com a própria variável igual a 1', () => {
    expect(realRtcSkipReason({ ...ready, env: {} })).toContain(REAL_RTC_ENV);
    for (const value of ['', '0', 'true', ' 1']) {
      expect(realRtcSkipReason({ ...ready, env: { [REAL_RTC_ENV]: value } })).not.toBeNull();
    }
    // A variável do ensaio da tela não liga este, e vice-versa.
    expect(realRtcSkipReason({ ...ready, env: { [REAL_SCREEN_ENV]: '1' } })).not.toBeNull();
    expect(realScreenSkipReason({ ...base, env: { [REAL_RTC_ENV]: '1' } })).not.toBeNull();
    expect(realRtcSkipReason({ ...ready, env: { [REAL_RTC_ENV]: '1' } })).toBeNull();
  });

  test('no WebKit ou sem o Python do agente continua pulado', () => {
    const env = { [REAL_RTC_ENV]: '1' };
    expect(realRtcSkipReason({ ...ready, env, browserName: 'webkit' })).not.toBeNull();
    expect(realRtcSkipReason({ ...ready, env, agentPythonExists: false })).not.toBeNull();
  });

  test('o spec real usa o gate e nenhum script ou workflow liga a variável', () => {
    for (const file of ['pc-direct-real.spec.ts', 'pc-screen-rtc-real.spec.ts']) {
      expect(readFileSync(resolve(__dirname, file), 'utf8')).toContain('realRtcSkipReason(');
    }
    expect(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')).not.toContain(
      REAL_RTC_ENV,
    );
    const workflows = resolve(__dirname, '../../../../.github/workflows');
    if (existsSync(workflows)) {
      for (const file of readdirSync(workflows)) {
        expect(readFileSync(resolve(workflows, file), 'utf8')).not.toContain(REAL_RTC_ENV);
      }
    }
  });
});
