import { problemOf } from './api-problem';
import { DEVICE_KEY_HEADER, DeviceKeys, PendingDeviceKey } from './device-keys';
import { underSessionLock } from './session-lock';
import { SignOutMark } from './sign-out-mark';

export class SessionOpening {
  /** Par gerado para a entrada em andamento; sobrevive a tentativas que falham e some quando uma delas dá certo. */
  private opening: Promise<PendingDeviceKey | null> | null = null;

  constructor(
    private readonly deviceKeys: DeviceKeys,
    private readonly signOutMark: SignOutMark,
  ) {}

  /**
   * Entrada que abre uma sessão nova (senha, convite, QR): manda a chave pública de um par recém-gerado e, se a entrada
   * deu certo (veio token de acesso), guarda o par no aparelho no lugar do anterior. A chave é por sessão: a API a amarra
   * à família do refresh que nasce aqui.
   */
  async open<T extends object>(
    request: (headers: Record<string, string> | undefined) => Promise<T>,
  ): Promise<T> {
    this.opening ??= this.deviceKeys.create();
    const key = await this.opening;
    const headers = key ? { [DEVICE_KEY_HEADER]: key.publicKey } : undefined;
    // Sob o mesmo bloqueio entre abas da renovação: a resposta desta entrada não se cruza com a de outra aba, e o cookie
    // que fica no navegador é sempre o da última a terminar (as outras abas o seguem pelo aviso de entrada).
    const [result, stored] = await underSessionLock(globalThis.navigator?.locks, async () => {
      const answer = await request(headers).catch((error: unknown) => {
        // A sessão pode ter nascido com este par sem a resposta chegar: a próxima entrada, talvez de outra conta, leva outro.
        const status = problemOf(error)?.status ?? 0;
        if (status === 0 || status >= 500) this.opening = null;
        throw error;
      });
      const signedIn =
        typeof (answer as { accessToken?: unknown } | null)?.accessToken === 'string';
      // Ainda sob o bloqueio: outra aba que espera por ele para terminar uma saída antiga já não encontra a marca e não
      // encerra a sessão que acabou de nascer.
      if (!signedIn) return [answer, null] as const;
      this.signOutMark.clear();
      this.opening = null;
      // O par da sessão anterior deixa de valer aqui, sob o bloqueio. Sem onde guardar o novo, a sessão vale do mesmo jeito:
      // só não terá recuperação.
      const commit = (key ? key.commit() : this.deviceKeys.discard()).catch(() => undefined);
      return [answer, { commit }] as const;
    });
    await stored?.commit;
    return result;
  }
}
