import { SHELL_QUERY_MESSAGE, SHELL_QUERY_TIMEOUT_MS, SHELL_REPLY, type ShellReply } from './sw-shell';

// Parte da página (usa `Window`): fica fora de sw-shell.ts, que o service worker importa e não tem o DOM.

/** Na página: pergunta ao `worker` se ele guarda os `scripts` (caminhos). `false` sem resposta válida no prazo. */
export function askWorkerServesShell(
  win: Window,
  worker: { postMessage(message: unknown, transfer: Transferable[]): void },
  scripts: readonly string[],
  timeoutMs: number = SHELL_QUERY_TIMEOUT_MS,
): Promise<boolean> {
  const Channel = (win as Window & typeof globalThis).MessageChannel as
    | typeof MessageChannel
    | undefined;
  if (scripts.length === 0 || typeof Channel !== 'function') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let channel: MessageChannel;
    try {
      channel = new Channel();
    } catch {
      resolve(false);
      return;
    }
    const finish = (value: boolean) => {
      win.clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close?.();
      resolve(value);
    };
    const timer = win.setTimeout(() => finish(false), timeoutMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      const reply = event.data as Partial<ShellReply> | null;
      finish(reply?.type === SHELL_REPLY && reply.serves === true);
    };
    try {
      worker.postMessage({ type: SHELL_QUERY_MESSAGE, scripts: [...scripts] }, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}
