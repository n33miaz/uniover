using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv;

/// <summary>Seção <c>Modules:Tv</c>. Só este módulo a lê.</summary>
public sealed class TvModuleOptions
{
    public const string SectionName = "Modules:Tv";

    /// <summary>Tempo que a API espera o agente responder a um comando com a sessão com a TV aberta.</summary>
    public int CommandTimeoutSeconds { get; set; } = 8;

    /// <summary>
    /// Maior, para quando a sessão com a TV não está aberta (dormindo, caída ou ligando): o agente reabre antes de responder
    /// (1, 2 e 4 s de espera entre as tentativas, e no máximo 20 s no total: <c>tv_session_warm_timeout_seconds</c> do agente).
    /// Tem de passar desse máximo com folga, senão a API desiste de um comando que o agente ainda está executando de
    /// forma legítima e a pessoa vê um erro com a TV a segundos de responder.
    /// </summary>
    public int HibernatingTimeoutSeconds { get; set; } = 25;

    /// <summary>
    /// Tempo que a API espera a limpeza da TV. É maior que o dos outros comandos: o agente fecha apps e mede a memória
    /// uma vez antes e outra depois, e se dá cerca de 25 s para isso.
    /// </summary>
    public int CleanupTimeoutSeconds { get; set; } = 30;

    /// <summary>
    /// Tempo que a API espera o desligamento com leitura. É o maior dos comandos de uma tecla: o agente pode abrir a sessão
    /// (até 20 s), ler a energia (2 s), apertar <c>POWER</c> uma vez e esperar a confirmação (5 s), e sem confirmação ele não
    /// repete a tecla. Responder a tempo importa: um 504 depois de a tecla ter saído levaria a pessoa a repetir o pedido.
    /// Por isso passa do tempo de abertura (<see cref="HibernatingTimeoutSeconds"/>) pela leitura e pela confirmação.
    /// </summary>
    public int PowerOffTimeoutSeconds { get; set; } = 30;

    /// <summary>
    /// Tempo que a API espera um passo do TV Livre. Instalar, definir como padrão e voltar ao original levam dezenas de
    /// segundos (baixar e conferir o APK, instalar, verificar a home nova, reativar apps); aplicar e mudar a visibilidade de
    /// apps também gravam no aparelho pelo ADB. Maior que o da limpeza: o agente roda esses passos fora do laço de
    /// mensagens e responde só no fim.
    /// </summary>
    public int LivreTimeoutSeconds { get; set; } = 90;

    /// <summary>
    /// Silêncio máximo do agente conectado para o elo (<c>link.state</c>) ainda valer. Passado esse tempo sem nenhuma
    /// mensagem dele, o elo é <c>pc_offline</c> e o último estado da TV não é mais mostrado como atual.
    /// </summary>
    public int LinkStaleSeconds { get; set; } = 90;

    /// <summary>
    /// Most shortcuts one TV stores; over it, the ones nobody chose go. A list of the agent carries at most 500 apps, and this is twice that.
    /// </summary>
    public int ShortcutsPerTv { get; set; } = 1000;

    /// <summary>
    /// Most bytes of icon in the shortcuts of one TV. A full list of 500 apps, each with the largest icon accepted (32 KB), fits.
    /// </summary>
    public int ShortcutIconBytesPerTv { get; set; } = 16 * 1024 * 1024;

    /// <summary>Most app icons one account keeps apart from its TVs; over it, the oldest go.</summary>
    public int AppIconsPerOwner { get; set; } = 500;

    /// <summary>Most bytes of image in those icons of one account; over it, the oldest go.</summary>
    public int AppIconBytesPerOwner { get; set; } = 8 * 1024 * 1024;

    /// <summary>Espera antes de gravar uma mudança de estado, para juntar oscilações rápidas numa escrita só.</summary>
    public int StateDebounceSeconds { get; set; } = 2;

    /// <summary>
    /// Teto do sono do laço dos desligamentos agendados quando não há pedido em aberto (ou o próximo é mais distante). O laço
    /// dorme até o próximo instante útil e é acordado por sinal ao criar, mudar ou cancelar; este tempo só cobre um pedido
    /// criado por outra instância. Longo de propósito: cada despertar acorda o banco gratuito, que dorme sem consulta.
    /// </summary>
    public int PowerOffReserveMinutes { get; set; } = 360;

    /// <summary>
    /// Janela, a partir da partida do processo, em que o laço dorme só <see cref="PowerOffStartupPollSeconds"/>: numa troca de
    /// instância a antiga ainda recebe pedidos que esta não viu por sinal, e o banco está acordado de qualquer forma.
    /// </summary>
    public int PowerOffStartupWindowMinutes { get; set; } = 10;

    public int PowerOffStartupPollSeconds { get; set; } = 60;

    /// <summary>
    /// Dias que o inbox do schema <c>tv</c> guarda o registro de um evento aplicado: 30 dias, o prazo em que o Devices ainda guarda
    /// as cópias do aviso na outbox e na fila de mortos, mais 7 de folga. A folga cobre com sobra a reentrega automática (com as 8
    /// tentativas padrão, cerca de 13 min) e a varredura de reserva (6 h por padrão). O mínimo aceito é 31.
    /// </summary>
    public int InboxRetentionDays { get; set; } = 37;

    /// <summary>
    /// Quanto tempo, em segundos, cada aviso de tela de espera aberta vale para o agente. O app o renova antes de vencer; se
    /// ele some (aba fechada, rede caída), o agente deixa de aceitar pedidos à TV quando o prazo acaba. De 5 a 120.
    /// </summary>
    public int PermissionLeaseSeconds { get; set; } = 15;

    /// <summary>
    /// Whether this start may run the last conversion of implicit access into memberships (ADR 0043, step d). Once the conversion
    /// is recorded this has no effect. If the record is missing and this is false, the API refuses to start: without the
    /// conversion some accounts would lose the TVs they use. Turn it off on an OLDER version when going back to one, because that
    /// version converts at every start.
    /// </summary>
    public bool ConvertImplicitAccess { get; set; } = true;

    /// <summary>How many times the start tries to read the record and convert before it gives up, or starts with the TV routes closed.</summary>
    public int ConversionStartAttempts { get; set; } = 3;

    /// <summary>Wait between two attempts; it doubles, up to the maximum below, while the API runs without knowing the record.</summary>
    public int ConversionRetrySeconds { get; set; } = 2;

    public int ConversionRetryMaxSeconds { get; set; } = 60;

    /// <summary>How long a link that shares a TV can be accepted.</summary>
    public int ShareLinkHours { get; set; } = 48;

    /// <summary>How many links of one TV may wait to be accepted at the same time.</summary>
    public int MaxShareLinksPerTv { get; set; } = 5;

    /// <summary>How many days a link that ended (expired, used or revoked) is still kept.</summary>
    public int ShareLinkRetentionDays { get; set; } = 30;

    /// <summary>How many TVs without a PC one account may have.</summary>
    public int MaxTvsWithoutPcPerAccount { get; set; } = 20;

    /// <summary>
    /// How many days a TV without a PC waits, before it can be joined to the one of a PC, after an app that does not follow a joined
    /// record last registered it or received it in a list.
    /// </summary>
    public int ForgettingAppDays { get; set; } = 14;

    /// <summary>
    /// For how long the closing of a replaced direct channel may still arrive after the next one opened. After this it is taken as the
    /// closing of the last one that opened. It only affects the time of use.
    /// </summary>
    public int DirectOverlapSeconds { get; set; } = 15;

    /// <summary>
    /// The longest wait before it is checked again whether who gave the permission of a phone to a PC still has the TV and the PC (ADR
    /// 0062). Long on purpose: events and requests start the check, and each wake of this timer wakes the free database.
    /// </summary>
    public int PhoneAccessCheckMinutes { get; set; } = 360;

    /// <summary>
    /// For how long, after another account commands a TV or touches its page, the TV counts as in use, and taking its PC to another TV is
    /// asked about first.
    /// </summary>
    public int InUseSeconds { get; set; } = 300;

    /// <summary>
    /// Whether a TV in use, whose PC does not reach it, goes by itself to another connected PC of the same account that finds the same TV and
    /// has none.
    /// </summary>
    public bool SwitchLostPc { get; set; } = true;

    /// <summary>For how long a PC has to be away before its TV may go to another one: a restart or an update is not the end of it.</summary>
    public int PcLostSeconds { get; set; } = 120;

    /// <summary>The least time between two looks for another PC for the same TV, each of which searches the network of a home.</summary>
    public int PcSwitchRestMinutes { get; set; } = 10;

    /// <summary>
    /// Whether a PC shared with an account (ADR 0050) is offered to connect a TV while it drives none. Off, only the PCs the account
    /// paired are listed and accepted; the TVs already connected through a shared PC stay as they are.
    /// </summary>
    public bool OfferSharedPcs { get; set; } = true;

    /// <summary>
    /// Whether the TVs of an account can be given to its family and guests (ADR 0058), as <c>Modules__Tv__Family</c>. Off, the module
    /// offers no TV and does not ask what an account receives: only the TVs it owns and the ones shared with it by a link are seen. Read
    /// when the API starts.
    /// </summary>
    public bool Family { get; set; } = true;

    /// <summary>
    /// How many lists in a row, all from a TV that is on, have to come without an app before it leaves the remote. A TV that is starting
    /// or turning off answers with a part of its apps.
    /// </summary>
    public int AppGoneAfterLists { get; set; } = 2;

    /// <summary>How far apart two of those lists have to be: two asked for in a row find the TV in the same moment.</summary>
    public int AppGoneMinimumGapMinutes { get; set; } = 10;

    public SseStreamOptions Sse { get; set; } = new();

    public AppGoneRule AppGone => new(AppGoneAfterLists, TimeSpan.FromMinutes(AppGoneMinimumGapMinutes));

    public TimeSpan DirectOverlap => TimeSpan.FromSeconds(DirectOverlapSeconds);

    public TimeSpan PhoneAccessCheck => TimeSpan.FromMinutes(PhoneAccessCheckMinutes);

    public TimeSpan InUse => TimeSpan.FromSeconds(InUseSeconds);

    public TimeSpan PcLost => TimeSpan.FromSeconds(PcLostSeconds);

    public TimeSpan PcSwitchRest => TimeSpan.FromMinutes(PcSwitchRestMinutes);

    public TimeSpan ShareLinkLifetime => TimeSpan.FromHours(ShareLinkHours);

    public TimeSpan ShareLinkRetention => TimeSpan.FromDays(ShareLinkRetentionDays);

    public TimeSpan ForgettingAppWait => TimeSpan.FromDays(ForgettingAppDays);

    public TimeSpan ConversionRetry => TimeSpan.FromSeconds(ConversionRetrySeconds);

    public TimeSpan ConversionRetryMax => TimeSpan.FromSeconds(ConversionRetryMaxSeconds);

    public TimeSpan InboxRetention => TimeSpan.FromDays(InboxRetentionDays);

    public TimeSpan PowerOffReserve => TimeSpan.FromMinutes(PowerOffReserveMinutes);

    public TimeSpan PowerOffStartupWindow => TimeSpan.FromMinutes(PowerOffStartupWindowMinutes);

    public TimeSpan PowerOffStartupPoll => TimeSpan.FromSeconds(PowerOffStartupPollSeconds);

    public TimeSpan CommandTimeout => TimeSpan.FromSeconds(CommandTimeoutSeconds);

    public TimeSpan PowerOffTimeout => TimeSpan.FromSeconds(PowerOffTimeoutSeconds);

    public TimeSpan CleanupTimeout => TimeSpan.FromSeconds(CleanupTimeoutSeconds);

    public TimeSpan LivreTimeout => TimeSpan.FromSeconds(LivreTimeoutSeconds);

    public TimeSpan HibernatingTimeout => TimeSpan.FromSeconds(HibernatingTimeoutSeconds);

    public TimeSpan LinkStale => TimeSpan.FromSeconds(LinkStaleSeconds);

    public TimeSpan StateDebounce => TimeSpan.FromSeconds(StateDebounceSeconds);

    /// <summary>Valores que quebrariam o módulo (tempos não positivos).</summary>
    public static bool IsValid(TvModuleOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return options.CommandTimeoutSeconds > 0
            && options.HibernatingTimeoutSeconds >= options.CommandTimeoutSeconds
            && options.CleanupTimeoutSeconds > 0
            && options.PowerOffTimeoutSeconds >= options.HibernatingTimeoutSeconds
            && options.LivreTimeoutSeconds > 0
            && options.StateDebounceSeconds >= 0
            && options.LinkStaleSeconds > 0
            && options.ShortcutsPerTv > 0
            && options.ShortcutIconBytesPerTv > 0
            && options.AppIconsPerOwner > 0
            && options.AppIconBytesPerOwner > 0
            && options.PowerOffReserveMinutes is >= 1 and <= 24 * 60
            && options.PowerOffStartupWindowMinutes is >= 0 and <= 60
            && options.PowerOffStartupPollSeconds is >= 1 and <= 600
            && options.InboxRetentionDays is > TvDirectUsed.RetentionDays and <= 3650
            && options.PermissionLeaseSeconds is >= 5 and <= 120
            && options.ConversionStartAttempts is >= 1 and <= 10
            && options.ConversionRetrySeconds is >= 1 and <= 60
            && options.ConversionRetryMaxSeconds >= options.ConversionRetrySeconds
            && options.ConversionRetryMaxSeconds <= 3600
            && options.ShareLinkHours is >= 1 and <= 30 * 24
            && options.MaxShareLinksPerTv is >= 1 and <= 100
            && options.ShareLinkRetentionDays is >= 1 and <= 3650
            && options.MaxTvsWithoutPcPerAccount is >= 1 and <= 1000
            && options.ForgettingAppDays is >= 1 and <= 365
            && options.DirectOverlapSeconds is >= 1 and <= 60
            && options.PhoneAccessCheckMinutes is >= 10 and <= 24 * 60
            && options.InUseSeconds is >= 10 and <= 3600
            && options.PcLostSeconds is >= 30 and <= 3600
            && options.PcSwitchRestMinutes is >= 1 and <= 24 * 60
            && options.AppGoneAfterLists is >= 1 and <= 10
            && options.AppGoneMinimumGapMinutes is >= 0 and <= 24 * 60
            && options.Sse.IsValid();
    }
}
