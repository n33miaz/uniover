import { ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Os processos Python do agente que os ensaios reais lançam (worker de tela, bandeja de mentira, canal direto): o
 * ambiente do agente (`uv sync` em `apps/agent`) ou o Python de `UNIOVER_E2E_AGENT_PYTHON`.
 */
export const AGENT_DIR = resolve(__dirname, '../../../agent');
export const AGENT_PYTHON =
  process.env['UNIOVER_E2E_AGENT_PYTHON'] ??
  resolve(
    AGENT_DIR,
    process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python',
  );

export const STEP_TIMEOUT_MS = 30_000;
const ON_WINDOWS = process.platform === 'win32';

export function agentPythonExists(): boolean {
  return existsSync(AGENT_PYTHON);
}

/** Lança o Python do agente com a pasta do agente como diretório (o pacote `tests` fica importável). */
export function spawnAgentPython(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): ChildProcess {
  return spawn(AGENT_PYTHON, ['-B', ...args], {
    cwd: AGENT_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
}

/** Um processo filho com a saída acumulada por linhas e a espera por uma linha. */
export class Child {
  readonly lines: string[] = [];
  /** O código de saída, só depois de a saída ter sido lida até o fim. */
  readonly exited: Promise<number | null>;
  private buffer = '';

  constructor(readonly process: ChildProcess) {
    process.stdout?.setEncoding('utf8');
    process.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk;
      const parts = this.buffer.split(/\r?\n/);
      this.buffer = parts.pop() ?? '';
      this.lines.push(...parts.filter((line) => line.length > 0));
    });
    this.exited = new Promise((done) => process.once('close', (code) => done(code)));
  }

  /** A primeira linha que casa com `match`, a partir da linha `from` (as anteriores já foram vistas). */
  async line(match: RegExp, timeoutMs = STEP_TIMEOUT_MS, from = 0): Promise<string> {
    const start = Date.now();
    for (;;) {
      const found = this.lines.slice(from).find((line) => match.test(line));
      if (found !== undefined) return found;
      if (Date.now() - start > timeoutMs) {
        throw new Error(
          `o processo não imprimiu ${match} a tempo (saída: ${this.lines.join(' | ')})`,
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async exitCode(timeoutMs = STEP_TIMEOUT_MS): Promise<number | null> {
    const timer = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('o processo não encerrou a tempo')), timeoutMs),
    );
    return Promise.race([this.exited, timer]);
  }

  /** Encerra o processo e os filhos dele (o Python do ambiente virtual lança o interpretador como filho). */
  kill(): Promise<void> {
    const pid = this.process.pid;
    if (pid === undefined || this.process.exitCode !== null) return Promise.resolve();
    if (!ON_WINDOWS) {
      this.process.kill('SIGKILL');
      return Promise.resolve();
    }
    return new Promise((done) =>
      execFile('taskkill', ['/pid', String(pid), '/t', '/f'], () => done()),
    );
  }
}
