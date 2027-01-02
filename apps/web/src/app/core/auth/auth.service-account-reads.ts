import type { SessionState } from '../session/session-state';
import type { AuthApi, MeResponse } from './auth-api';
import type { AuthConfig } from './auth-config';

/** O que levou a reler a conta: uma renovação de token, a volta da aba para o primeiro plano ou um 403 de acesso. */
export type UserRefreshTrigger = 'renewal' | 'foreground' | 'forbidden';

/**
 * As leituras da conta (`GET /me`): uma em voo por vez, com os tetos de idade de cada gatilho. Pertence ao `AuthService`,
 * que cria um só; `readAuthorized` lê pela chamada autenticada dele e `sessionEpoch` muda quando a sessão é encerrada.
 */
export class AccountReads {
  /** A leitura de `/me` em voo (todo gatilho a divide) e o instante em que a última começou (falha também conta). */
  private userRead: Promise<void> | null = null;
  private lastUserReadAt = Number.NEGATIVE_INFINITY;
  /** Intervalo mínimo para o próximo gatilho de 403: curto até uma leitura provocada por 403 voltar sem mudança. */
  private forbiddenGapMs: number;

  constructor(
    private readonly session: SessionState,
    private readonly api: AuthApi,
    private readonly config: AuthConfig,
    private readonly readAuthorized: () => Promise<MeResponse>,
    private readonly sessionEpoch: () => number,
  ) {
    this.forbiddenGapMs = config.userMinGapMs;
  }

  /**
   * Relê a conta (`GET /me`) para o nome, o papel e as permissões da tela acompanharem o servidor, que reavalia as
   * permissões a cada 30 s. É o único caminho dos três gatilhos: todos dividem a mesma leitura em voo e o mesmo teto de
   * idade, então nunca há tempestade de leituras nem polling de intervalo curto.
   * - `renewal`: sempre lê (renovar é raro e já trocou o token); entra na leitura que já estiver em voo.
   * - `foreground`: só se a última tentativa tem mais de `userMaxAgeMs`.
   * - `forbidden`: só depois do piso `userMinGapMs`. Se a leitura anterior provocada por um 403 voltou sem mudança, o 403
   *   não era permissão desatualizada (rota de administrador para um convidado, por exemplo): o teto volta a ser o
   *   inteiro até uma leitura trazer mudança. O administrador tem tudo, então nunca relê por 403.
   *
   * Mudou o conjunto de permissões (comparado pelo conteúdo)? O sinal troca uma vez; igual, não avisa ninguém. Falhar
   * (rede, 5xx) mantém o último valor, não derruba a sessão e deixa o próximo gatilho tentar de novo. Um 401 segue o
   * caminho de sempre da sessão vencida (renova; se o refresh também recusar, volta ao login). `freshToken` é o token
   * recém-emitido da renovação: lê com ele, sem passar pela validação que poderia renovar de novo. Nunca rejeita.
   */
  refresh(trigger: UserRefreshTrigger, freshToken?: string): Promise<void> {
    if (this.userRead) return this.userRead;
    if (this.session.status() !== 'authenticated') return Promise.resolve();
    if (trigger === 'forbidden' && this.session.role() === 'owner') return Promise.resolve();
    const gap =
      trigger === 'renewal'
        ? 0
        : trigger === 'foreground'
          ? this.config.userMaxAgeMs
          : this.forbiddenGapMs;
    if (Date.now() - this.lastUserReadAt < gap) return Promise.resolve();

    const read: Promise<void> = this.fetchUser(trigger, () =>
      freshToken ? this.api.me(freshToken) : this.readAuthorized(),
    ).finally(() => {
      if (this.userRead === read) this.userRead = null;
    });
    this.userRead = read;
    return read;
  }

  /**
   * Garante que o usuário da sessão esteja carregado quando há sessão confirmada: se a leitura logo depois do login
   * falhou (o servidor oscilou), tenta de novo uma vez. Falhar de novo não é erro: sem usuário, o guarda deixa a pessoa
   * seguir (rede ruim nunca a prende) e a pergunta do nome vem na próxima vez.
   *
   * A espera tem teto (metade do prazo da primeira confirmação): a primeira tela depende deste guarda, e uma leitura
   * de `/me` lenta (o banco acordando, o servidor dormindo) deixava a navegação parada, sem nenhum conteúdo, por tanto
   * tempo quanto a API levasse. Passado o teto o guarda libera a tela; a leitura segue em voo (é a mesma, sem pedido
   * a mais) e o nome entra na saudação quando chegar.
   */
  async ensure(): Promise<void> {
    if (this.session.user() || this.session.status() !== 'authenticated') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const patience = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.round(this.config.initTimeoutMs / 2));
    });
    // Falhar de novo não é erro (`fetchUser` engole): sem usuário a sessão vale do mesmo jeito (ver acima).
    await Promise.race([this.refresh('renewal'), patience]);
    clearTimeout(timer);
  }

  /** Resolves when the read in flight ends; at once when there is none. */
  settled(): Promise<void> {
    return this.userRead ?? Promise.resolve();
  }

  /** Primeira leitura da conta com o token recém-emitido (login, convite, primeira renovação). */
  load(token: string): Promise<void> {
    // Fica registrada como a leitura em voo: quem pedir a conta enquanto ela não volta (o guarda de boas-vindas) entra
    // nela em vez de abrir uma segunda leitura.
    const read: Promise<void> = this.fetchUser(null, () => this.api.me(token)).finally(() => {
      if (this.userRead === read) this.userRead = null;
    });
    this.userRead = read;
    return read;
  }

  /**
   * Faz a leitura de `/me` e aplica o resultado; é onde toda leitura passa. Marca o início da tentativa (falha também
   * conta para o teto) e engole qualquer erro: o nome e as permissões são conforto, sem a leitura fica o último valor e
   * a sessão vale do mesmo jeito. Descarta a resposta de uma sessão que já foi encerrada.
   */
  private async fetchUser(
    trigger: UserRefreshTrigger | null,
    read: () => Promise<MeResponse>,
  ): Promise<void> {
    this.lastUserReadAt = Date.now();
    const epoch = this.sessionEpoch();
    let me: MeResponse;
    try {
      me = await read();
    } catch {
      // Sem resposta útil a leitura de um 403 também não trouxe mudança: o próximo 403 espera o teto inteiro.
      if (trigger === 'forbidden') this.forbiddenGapMs = this.config.userMaxAgeMs;
      return;
    }
    if (epoch !== this.sessionEpoch()) return;
    const changed = this.session.setUser(me);
    if (changed) this.forbiddenGapMs = this.config.userMinGapMs;
    else if (trigger === 'forbidden') this.forbiddenGapMs = this.config.userMaxAgeMs;
  }
}
