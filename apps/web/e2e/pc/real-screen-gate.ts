/**
 * Decide se o ensaio real da tela do PC pode rodar.
 *
 * O ensaio abre uma janela verde em tela cheia, sempre no topo, no monitor principal de quem o executa. Por isso só
 * roda com opt-in explícito (`UNIOVER_E2E_REAL_SCREEN=1`), nunca na CI e nunca por padrão. Não ligue a variável em
 * script, workflow nem configuração: nunca execute o ensaio numa máquina que alguém esteja usando.
 */
export const REAL_SCREEN_ENV = 'UNIOVER_E2E_REAL_SCREEN';

export interface RealScreenGateInput {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly browserName: string;
  readonly agentPythonExists: boolean;
  readonly agentPython?: string;
}

/** O motivo de pular o ensaio, ou `null` quando ele pode rodar. */
export function realScreenSkipReason(input: RealScreenGateInput): string | null {
  const { env, platform, browserName, agentPythonExists } = input;
  if (env[REAL_SCREEN_ENV] !== '1') {
    return `ensaio real desligado: defina ${REAL_SCREEN_ENV}=1 (abre uma janela em tela cheia e captura o monitor principal; nunca numa máquina em uso)`;
  }
  if (env['CI']) return 'o ensaio real nunca roda na CI (abre janela no desktop do executor)';
  if (platform !== 'win32') return 'o ensaio real da tela só roda no Windows';
  if (browserName !== 'chromium') {
    return 'o ensaio real usa o Chromium (o projeto WebKit não tem WebRTC)';
  }
  if (!agentPythonExists) {
    return `sem o ambiente do agente em ${input.agentPython ?? 'apps/agent/.venv'}: rode "uv sync" em apps/agent ou defina UNIOVER_E2E_AGENT_PYTHON`;
  }
  return null;
}

/**
 * O ensaio real do canal direto (`pc-direct-real.spec.ts`) não abre janela nem captura nada: o Chromium negocia com o
 * `aiortc` do agente sem o tráfego sair da máquina e o PC do outro lado é de mentira (só anota o que receberia). Mesmo
 * assim lança processos do agente, então também é opt-in, com a própria variável, e nenhum script a define.
 */
export const REAL_RTC_ENV = 'UNIOVER_E2E_REAL_RTC';

export type RealRtcGateInput = Omit<RealScreenGateInput, 'platform'>;

/** O motivo de pular o ensaio do canal direto, ou `null` quando ele pode rodar. */
export function realRtcSkipReason(input: RealRtcGateInput): string | null {
  const { env, browserName, agentPythonExists } = input;
  if (env[REAL_RTC_ENV] !== '1') {
    return `ensaio real do canal direto desligado: defina ${REAL_RTC_ENV}=1`;
  }
  if (browserName !== 'chromium') {
    return 'o ensaio real usa o Chromium (o projeto WebKit não tem WebRTC)';
  }
  if (!agentPythonExists) {
    return `sem o ambiente do agente em ${input.agentPython ?? 'apps/agent/.venv'}: rode "uv sync" em apps/agent ou defina UNIOVER_E2E_AGENT_PYTHON`;
  }
  return null;
}
