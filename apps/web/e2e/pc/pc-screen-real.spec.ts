import type { BrowserContext, Page } from '@playwright/test';
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test as baseTest } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, mockPcApi } from './pc-mock';
import { realScreenSkipReason } from './real-screen-gate';
import { installFakeRtc } from './rtc-fake';

/**
 * Ensaio real da tela do PC: navegador Chromium de verdade, worker de tela de verdade (o mesmo processo que o agente
 * lança) e a captura real do monitor principal. Só o resto é de mentira: a API (rotas do Playwright), o canal de controle
 * do PC (o dublê de `rtc-fake.ts`, que só precisa existir para a aba abrir a tela) e a bandeja, que aqui é um pequeno
 * processo que fala o protocolo real da bandeja (carimbo de vida, confirmação da visualização e pedido de parada).
 *
 * Fica de fora da rodada comum: só roda no Windows, com `UNIOVER_E2E_REAL_SCREEN=1` e o ambiente do agente pronto
 * (`uv sync` em `apps/agent`). Cobre uma janela inofensiva em tela cheia durante alguns segundos (ver o README do e2e).
 *
 * ATENÇÃO: este ensaio abre uma janela verde em tela cheia, sempre no topo, no monitor principal de quem o executa, e
 * cobre a tela por alguns segundos. É opt-in (`UNIOVER_E2E_REAL_SCREEN=1`, decidido em `real-screen-gate.ts`), nunca roda
 * na CI e nenhum script padrão liga a variável. NUNCA o execute numa máquina que alguém esteja usando.
 */

const AGENT_DIR = resolve(__dirname, '../../../agent');
const PYTHON =
  process.env['UNIOVER_E2E_AGENT_PYTHON'] ?? resolve(AGENT_DIR, '.venv/Scripts/python.exe');
// Cor lisa da janela de ensaio: o quadro que chega ao app precisa tê-la nos cantos livres do texto.
const MARKER = { r: 29, g: 155, b: 100 };
const COLOR_TOLERANCE = 40;
const STEP_TIMEOUT_MS = 30_000;
const DESKTOP_HIDDEN =
  'a captura não enxerga a janela de ensaio: desbloqueie o Windows e deixe a sessão interativa aberta';

const test = baseTest.extend({
  launchOptions: async ({ browserName }, use) => {
    await use({
      args: browserName === 'chromium' ? ['--disable-features=WebRtcHideLocalIpsWithMdns'] : [],
    });
  },
});

test.use({ serviceWorkers: 'block' });

// A bandeja de mentira: carimba que está viva, confirma toda visualização que aparece e, ao receber `stop`, faz o
// mesmo pedido de parada que o menu da bandeja faz. Imprime `tray-ready`, `seen <id>` e `gone` para o teste acompanhar.
const TRAY_SCRIPT = `
import sys, threading, time
from uniover_agent.adapters.pc_screen_presence import (
    TrayBeat, acknowledge_viewing, request_screen_stop, viewing_session,
)

current = None

def listen():
    for line in sys.stdin:
        if line.strip() == "stop" and current:
            print("stop-sent" if request_screen_stop(current) else "stop-missed", flush=True)
    sys.exit(0)

threading.Thread(target=listen, daemon=True).start()
beat = TrayBeat()
beat.beat()
print("tray-ready", flush=True)
seen = None
while True:
    beat.beat()
    current = viewing_session()
    if current:
        acknowledge_viewing(current)
    if current != seen:
        print(("seen " + current) if current else "gone", flush=True)
        seen = current
    time.sleep(0.1)
`;

// A janela inofensiva: cor lisa em tela cheia no monitor principal, para a captura real só ver isto. Esc fecha; sozinha
// ela também se fecha depois de 120 s.
const COVER_SCRIPT = `
import sys, time, tkinter
from PIL import ImageGrab
root = tkinter.Tk()
root.title("Ensaio de tela do UniOver")
root.configure(bg="#%02x%02x%02x" % (${MARKER.r}, ${MARKER.g}, ${MARKER.b}), cursor="none")
root.attributes("-fullscreen", True)
root.attributes("-topmost", True)
tkinter.Label(
    root, text="Ensaio de tela - conteudo inofensivo (Esc fecha)", fg="white",
    bg=root["bg"], font=("Segoe UI", 28),
).place(relx=0.5, rely=0.5, anchor="center")
root.bind("<Escape>", lambda _event: root.destroy())
root.after(120000, root.destroy)
root.update()
# Confere que a captura enxerga a janela: com o Windows bloqueado ou sem sessão interativa ela não aparece na captura.
time.sleep(0.7)
root.update()
shot = ImageGrab.grab()
pixel = shot.getpixel((shot.width // 8, shot.height // 8))
expected = (${MARKER.r}, ${MARKER.g}, ${MARKER.b})
visible = all(abs(a - b) <= ${COLOR_TOLERANCE} for a, b in zip(pixel[:3], expected))
print("covered" if visible else "hidden", flush=True)
root.mainloop()
`;

/** Um processo filho com a saída acumulada por linhas e a espera por uma linha. */
class Child {
  readonly lines: string[] = [];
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
    this.exited = new Promise((done) => process.once('exit', (code) => done(code)));
  }

  async line(match: RegExp, timeoutMs = STEP_TIMEOUT_MS): Promise<string> {
    const start = Date.now();
    for (;;) {
      const found = this.lines.find((line) => match.test(line));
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
    return new Promise((done) =>
      execFile('taskkill', ['/pid', String(pid), '/t', '/f'], () => done()),
    );
  }
}

function skipReason(browserName: string): string | null {
  return realScreenSkipReason({
    env: process.env,
    platform: process.platform,
    browserName,
    agentPythonExists: existsSync(PYTHON),
    agentPython: PYTHON,
  });
}

interface Rehearsal {
  readonly tray: Child;
  readonly worker: { child: Child | null };
}

let identity: IdentityMock;
let pc: PcMock;
let cover: Child | null = null;
let tray: Child | null = null;
let worker: Child | null = null;

/** Sobe a janela inofensiva e a bandeja, e prepara a rota que entrega a oferta de tela ao worker real. */
async function startRehearsal(context: BrowserContext, home: string): Promise<Rehearsal | null> {
  // A pasta do ensaio dá à bandeja e ao worker um nome de objeto do Windows só deles: a bandeja de verdade deste PC
  // nunca vê esta visualização.
  const env = { ...process.env, UNIOVER_HOME: home, PYTHONIOENCODING: 'utf-8' };
  const python = (args: string[]) =>
    spawn(PYTHON, ['-B', ...args], {
      cwd: AGENT_DIR,
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });

  cover = new Child(python(['-c', COVER_SCRIPT]));
  if ((await cover.line(/^(covered|hidden)$/)) === 'hidden') return null;
  tray = new Child(python(['-c', TRAY_SCRIPT]));
  // O ícone precisa estar carimbado antes de o worker responder: ele recusa a oferta sem bandeja viva.
  await tray.line(/^tray-ready$/);

  const rehearsal: Rehearsal = { tray, worker: { child: null } };
  await context.route('**/api/v1/pc/rtc/offer', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (!body?.['parentSessionId']) return route.fallback();
    const token = randomBytes(24).toString('hex');
    const started = new Child(python(['-m', 'uniover_agent.adapters.pc_screen_worker']));
    worker = started;
    rehearsal.worker.child = started;
    const offer = {
      sdp: body['sdp'],
      token,
      tokenTtlSeconds: 30,
      maxLifetimeSeconds: 80,
      extraRanges: [],
    };
    started.process.stdin?.write(`${JSON.stringify(offer)}\n`);
    const answer = JSON.parse(await started.line(/^\{/)) as Record<string, unknown>;
    if (typeof answer['sdp'] !== 'string') {
      return route.fulfill({ status: 502, body: JSON.stringify(answer) });
    }
    return route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: '0192f1e4-0000-7000-8000-00000000a001',
        sdp: answer['sdp'],
        token,
        scopes: ['screen'],
        expiresInSeconds: 30,
      }),
    });
  });
  return rehearsal;
}

/** O pixel (em 0–255) de um ponto relativo do que o app pintou no `canvas` da tela. */
async function paintedPixel(
  page: Page,
  x: number,
  y: number,
): Promise<{ r: number; g: number; b: number } | null> {
  return page.locator('canvas[aria-label="Tela do PC"]').evaluate(
    (canvas: HTMLCanvasElement, point) => {
      if (canvas.width < 16 || canvas.height < 16) return null;
      const context = canvas.getContext('2d');
      if (!context) return null;
      const [r, g, b] = context.getImageData(
        Math.floor(canvas.width * point.x),
        Math.floor(canvas.height * point.y),
        1,
        1,
      ).data;
      return { r, g, b };
    },
    { x, y },
  );
}

function nearMarker(pixel: { r: number; g: number; b: number } | null): boolean {
  return (
    pixel !== null &&
    Math.abs(pixel.r - MARKER.r) <= COLOR_TOLERANCE &&
    Math.abs(pixel.g - MARKER.g) <= COLOR_TOLERANCE &&
    Math.abs(pixel.b - MARKER.b) <= COLOR_TOLERANCE
  );
}

test.describe('tela do PC com navegador e worker reais (/pc/tela)', () => {
  test.skip(({ browserName }) => skipReason(browserName) !== null, 'ensaio real indisponível');

  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    pc = await mockPcApi(context, identity);
    // Só a visualização: sem os controles de toque, o que está em jogo é a imagem e o encerramento.
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
    // O RTCPeerConnection de verdade fica guardado; o dublê assume o controle do PC e, só na conexão marcada, o app
    // recebe o de verdade (a da tela).
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>)['__nativeRtc'] = window.RTCPeerConnection;
    });
    await installFakeRtc(page);
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      const Fake = w['RTCPeerConnection'] as new (config?: unknown) => unknown;
      const Native = w['__nativeRtc'] as new (config?: unknown) => unknown;
      w['RTCPeerConnection'] = function (config?: unknown) {
        if (w['__rtcRealNext'] === true) {
          w['__rtcRealNext'] = false;
          return new Native(config);
        }
        return new Fake(config);
      };
    });
  });

  test.afterEach(async () => {
    // Nenhuma janela em tela cheia nem processo solto sobra, mesmo que o teste falhe no meio.
    await Promise.all([cover?.kill(), tray?.kill(), worker?.kill()]);
    cover = tray = worker = null;
  });

  async function openRealScreen(page: Page, rehearsal: Rehearsal): Promise<string> {
    await page.goto('/pc/tela');
    const open = page.getByRole('button', { name: 'Ver a tela' });
    await expect(open).toBeEnabled();
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>)['__rtcRealNext'] = true;
    });
    await open.click();

    // A bandeja viu e confirmou a visualização, e o quadro de verdade chegou: cor lisa da janela inofensiva.
    const seen = await rehearsal.tray.line(/^seen [0-9a-f]{32}$/);
    const canvas = page.locator('canvas[aria-label="Tela do PC"]');
    await expect(canvas).toBeVisible({ timeout: STEP_TIMEOUT_MS });
    await expect
      .poll(async () => nearMarker(await paintedPixel(page, 0.12, 0.12)), {
        timeout: STEP_TIMEOUT_MS,
        message: 'o quadro real não chegou com a cor da janela de ensaio',
      })
      .toBe(true);
    expect(nearMarker(await paintedPixel(page, 0.88, 0.88))).toBe(true);
    return seen.slice('seen '.length);
  }

  /** O worker terminou limpo: saiu com 0, sem erro na saída, e a bandeja não vê mais a visualização. */
  async function expectCleanEnd(rehearsal: Rehearsal): Promise<void> {
    const child = rehearsal.worker.child;
    expect(child).not.toBeNull();
    expect(await child?.exitCode()).toBe(0);
    expect(child?.lines.filter((line) => line.includes('"error"'))).toEqual([]);
    await rehearsal.tray.line(/^gone$/, 10_000);
  }

  test('mostra um quadro real do monitor e encerra quando o app para', async ({
    context,
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const rehearsal = await startRehearsal(context, testInfo.outputPath('uniover-home'));
    if (!rehearsal) return test.skip(true, DESKTOP_HIDDEN);
    await openRealScreen(page, rehearsal);

    await page.getByRole('button', { name: 'Parar' }).click();
    await expect(page.getByRole('button', { name: 'Ver a tela' })).toBeVisible();
    await expectCleanEnd(rehearsal);
  });

  test('encerra a tela quando o dono pede a parada pela bandeja', async ({
    context,
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const rehearsal = await startRehearsal(context, testInfo.outputPath('uniover-home'));
    if (!rehearsal) return test.skip(true, DESKTOP_HIDDEN);
    await openRealScreen(page, rehearsal);

    tray?.process.stdin?.write('stop\n');
    await rehearsal.tray.line(/^stop-sent$/);
    // O worker fecha o canal; o app volta a oferecer a tela.
    await expect(page.getByRole('button', { name: 'Ver a tela' })).toBeVisible({
      timeout: STEP_TIMEOUT_MS,
    });
    await expectCleanEnd(rehearsal);
  });
});
