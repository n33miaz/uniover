using UniOver.Modules.Devices.Features.PcSharing;
using UniOver.Modules.Devices.Features.PcUsageTime;
using UniOver.Modules.Devices.Features.RemoteIce;

namespace UniOver.Modules.Devices;

/// <summary>Pareamento (<c>Modules:Devices:Pairing</c>): padrões aprovados pelo dono.</summary>
public sealed class PairingOptions
{
    /// <summary>Validade do código (10 min): tempo de abrir o app e digitar, curto para o código não ficar solto.</summary>
    public int ExpiresMinutes { get; set; } = 10;

    /// <summary>Intervalo mínimo entre consultas do agente; mais rápido que isso responde <c>slow_down</c>.</summary>
    public int MinPollIntervalSeconds { get; set; } = 5;

    /// <summary>Pareamentos abertos ao mesmo tempo (a rota é anônima: o teto impede encher a tabela).</summary>
    public int MaxActive { get; set; } = 5;

    /// <summary>
    /// Pareamentos abertos ao mesmo tempo por cliente anônimo (mesmo IP, ou mesma identidade do PC quando enviada): um só
    /// cliente não ocupa o teto global e não impede os outros de parear.
    /// </summary>
    public int MaxActivePerClient { get; set; } = 2;

    /// <summary>
    /// Aprovar exige passkey. <c>false</c> só é respeitado em Development, para testar o fluxo por <c>curl</c>
    /// enquanto não existe a tela; em qualquer outro ambiente a exigência vale sempre.
    /// </summary>
    public bool RequireStepUp { get; set; } = true;

    /// <summary>
    /// Computadores ativos (não revogados) que uma conta de convidado pode ter pareados por conta própria. O dono não tem
    /// limite aqui; o convidado que chega ao teto precisa que o administrador revogue um para parear outro.
    /// </summary>
    public int MaxPerGuest { get; set; } = 2;

    /// <summary>Quanto vale uma instalação começada na página <c>/conectar</c>: baixar, abrir e preparar o PC cabem aqui.</summary>
    public int SessionMinutes { get; set; } = 120;

    /// <summary>Quanto vale o bilhete que a página entrega ao programa do mesmo computador.</summary>
    public int TicketSeconds { get; set; } = 60;

    /// <summary>O máximo que uma consulta fica aberta à espera da mudança (menos que o limite de ociosidade dos proxies).</summary>
    public int MaxWaitSeconds { get; set; } = 25;

    /// <summary>
    /// A leitura do QR conecta sem confirmação quando a instalação, o computador e o celular estão na mesma rede. <c>false</c> volta
    /// a pedir a confirmação sempre.
    /// </summary>
    public bool ConnectOnScan { get; set; } = true;

    /// <summary>Por quanto tempo quem conectou pode desfazer pelo próprio aviso.</summary>
    public int UndoMinutes { get; set; } = 15;

    public TimeSpan UndoWindow => TimeSpan.FromMinutes(UndoMinutes);

    public TimeSpan SessionValidity => TimeSpan.FromMinutes(SessionMinutes);

    public TimeSpan TicketValidity => TimeSpan.FromSeconds(TicketSeconds);

    public TimeSpan WaitFor(int? seconds) => TimeSpan.FromSeconds(Math.Clamp(seconds ?? 0, 0, MaxWaitSeconds));

    public TimeSpan Validity => TimeSpan.FromMinutes(ExpiresMinutes);

    public TimeSpan MinPollInterval => TimeSpan.FromSeconds(MinPollIntervalSeconds);
}

/// <summary>
/// Aprovação para agir na tela de bloqueio (<c>Modules:Devices:UnlockApproval</c>, ADR 0041). Desligada por padrão; sem uma
/// chave válida, ligar não tem efeito. Lida na partida da API.
/// </summary>
public sealed class UnlockApprovalOptions
{
    public bool Enabled { get; set; }

    /// <summary>Janela que cada prova assina, em segundos (de 1 a 120, o máximo que o ajudante do PC aceita).</summary>
    public int ProofSeconds { get; set; } = 120;

    /// <summary>Chave Ed25519 só desta assinatura: semente de 32 bytes em base64. É segredo: vem do ambiente, nunca do repositório.</summary>
    public string SigningKey { get; set; } = string.Empty;

    /// <summary>A chave anterior, durante uma troca, para os PCs que ainda só fixaram ela.</summary>
    public string PreviousSigningKey { get; set; } = string.Empty;

    /// <summary>
    /// Tentativas por minuto de cada pessoa. Uma aprovação normal gasta duas (a que pede a passkey e a que vale). Fica abaixo
    /// do limite da rota (<c>maintenance</c>) porque só esta recusa deixa linha na auditoria.
    /// </summary>
    public int AttemptsPerMinutePerPerson { get; set; } = 10;

    /// <summary>Tentativas por minuto para cada PC.</summary>
    public int AttemptsPerMinutePerPc { get; set; } = 6;

    internal static bool IsValid(UnlockApprovalOptions o) =>
        o.ProofSeconds is >= 1 and <= Features.UnlockApproval.UnlockProof.MaxSeconds
        && o.AttemptsPerMinutePerPerson >= 1
        && o.AttemptsPerMinutePerPc >= 1;
}

/// <summary>
/// Access before the first sign-in (<c>Modules:Devices:PrelogonAccess</c>, ADR 0046). Off by default. It signs with the keys of
/// <see cref="UnlockApprovalOptions"/>, so without that option and a valid key turning it on has no effect. Read when the API starts.
/// </summary>
public sealed class PrelogonAccessOptions
{
    public bool Enabled { get; set; }

    /// <summary>The window each proof signs, in seconds (from 1 to 120, the most the helper of the PC accepts).</summary>
    public int ProofSeconds { get; set; } = 120;

    /// <summary>Attempts per minute of each person. A connection takes up to three: the setup, and the approval before and after the passkey.</summary>
    public int AttemptsPerMinutePerPerson { get; set; } = 10;

    /// <summary>Attempts per minute for each PC.</summary>
    public int AttemptsPerMinutePerPc { get; set; } = 6;

    /// <summary>
    /// Messages per minute the PC sends on its channel; one more closes it. In normal use it sends about 2, plus up to 6 for each
    /// connection.
    /// </summary>
    public int MessagesPerMinute { get; set; } = 120;

    /// <summary>
    /// The longest, in seconds, that an accepted proof keeps the PC busy when nothing else is heard from it. By default, the longest life
    /// of a connection.
    /// </summary>
    public int BusyAfterApprovalSeconds { get; set; } = 900;

    /// <summary>
    /// How often, in seconds, the API confirms in the database that the sign-in and the permission behind an approved connection still
    /// hold: the longest the connection outlives an access that ended in another instance. Nothing is read without an approved connection.
    /// </summary>
    public int SessionCheckSeconds { get; set; } = 5;

    public TimeSpan SessionCheckInterval => TimeSpan.FromSeconds(SessionCheckSeconds);

    internal static bool IsValid(PrelogonAccessOptions o) =>
        o.ProofSeconds is >= 1 and <= Features.UnlockApproval.UnlockProof.MaxSeconds
        && o.AttemptsPerMinutePerPerson >= 1
        && o.AttemptsPerMinutePerPc >= 1
        && o.MessagesPerMinute >= 1
        && o.BusyAfterApprovalSeconds >= 1
        && o.SessionCheckSeconds is >= 1 and <= 60;
}

/// <summary>Tudo que é ajustável do módulo, em <c>Modules:Devices</c>.</summary>
public sealed class DevicesModuleOptions
{
    public const string SectionName = "Modules:Devices";

    public PairingOptions Pairing { get; set; } = new();

    public UnlockApprovalOptions UnlockApproval { get; set; } = new();

    public PrelogonAccessOptions PrelogonAccess { get; set; } = new();

    public PcSharingOptions PcSharing { get; set; } = new();

    public PcUsageTimeOptions PcUsageTime { get; set; } = new();

    public RemoteIceOptions RemoteIce { get; set; } = new();

    /// <summary>
    /// The PCs reach the family and the guests of who paired them (ADR 0058). On by default; with <c>false</c> the module does not ask the
    /// family, offers it no PC, and only what was shared by a link goes on. Read when the API starts.
    /// </summary>
    public bool Family { get; set; } = true;

    /// <summary>Permite solicitar ao agente uma leitura da área de transferência do PC.</summary>
    public bool PcClipboardRead { get; set; }

    /// <summary>
    /// Liga os arquivos do PC (as rotas <c>/pc/files</c>, o escopo <c>files</c> do canal direto e a capacidade em <c>features</c>). Ligada
    /// por padrão; com <c>false</c> nenhum agente a declara e nenhum pedido sai. Lida na partida.
    /// </summary>
    public bool PcFiles { get; set; } = true;

    /// <summary>Minutos sem uso até a sessão de arquivos acabar e pedir a passkey de novo.</summary>
    public int PcFilesIdleMinutes { get; set; } = 15;

    public TimeSpan PcFilesIdle => TimeSpan.FromMinutes(PcFilesIdleMinutes);

    /// <summary>
    /// Lists in <c>features</c> that a PC may take the permission a TV gave to the phone (ADR 0062). On by default; with <c>false</c> no
    /// agent declares it, so nothing of it is sent to a PC, and a pending removal waits until it is on again. Read when the API starts.
    /// </summary>
    public bool TvPhoneAccess { get; set; } = true;

    /// <summary>
    /// Quem não tem PC próprio, mas abre o app na mesma rede de um PC conectado de outra conta, fica sabendo dele (só o nome) no
    /// estado do controle do PC, para a tela explicar o próximo passo em vez de "em breve". Nunca libera o controle.
    /// </summary>
    public bool PcNearbyHint { get; set; } = true;

    /// <summary>Quanto tempo uma validação de token fica em memória (a revogação a invalida antes).</summary>
    public int TokenCacheSeconds { get; set; } = 30;

    public TimeSpan TokenCacheLifetime => TimeSpan.FromSeconds(TokenCacheSeconds);

    /// <summary>
    /// Falhas de token (inexistente ou revogado) toleradas por IP na janela antes de a API parar de consultar o banco por
    /// aquela origem. Um agente com token certo e em cache não conta; um com token velho para de tentar sozinho.
    /// </summary>
    public int TokenFailureLimit { get; set; } = 10;

    public int TokenFailureWindowSeconds { get; set; } = 60;

    public TimeSpan TokenFailureWindow => TimeSpan.FromSeconds(TokenFailureWindowSeconds);

    /// <summary>
    /// Teto do sono do laço que vigia as quedas dos agentes. O laço decide em memória e só consulta o banco no instante em que uma
    /// queda vale, na partida, quando um agente volta ou é revogado; este tempo é a conciliação de reserva (cobre um limite
    /// alterado pelo dono e uma mudança que outra instância viu). Longo de propósito: cada consulta acorda o banco gratuito.
    /// </summary>
    public int OutageReserveMinutes { get; set; } = 360;

    public TimeSpan OutageReserve => TimeSpan.FromMinutes(OutageReserveMinutes);

    /// <summary>Valores que quebrariam a regra (zero ou negativo); o módulo prefere cair na partida a se comportar mal.</summary>
    internal static bool IsValid(DevicesModuleOptions o) =>
        UnlockApprovalOptions.IsValid(o.UnlockApproval)
        && PrelogonAccessOptions.IsValid(o.PrelogonAccess)
        && PcSharingOptions.IsValid(o.PcSharing)
        && PcUsageTimeOptions.IsValid(o.PcUsageTime)
        && RemoteIceOptions.IsValid(o.RemoteIce)
        && o.Pairing.ExpiresMinutes is >= 1 and <= 60
        && o.Pairing.MinPollIntervalSeconds is >= 1 and <= 600
        && o.Pairing.MaxActive >= 1
        && o.Pairing.MaxActivePerClient >= 1
        && o.Pairing.MaxPerGuest >= 1
        && o.Pairing.SessionMinutes is >= 5 and <= 24 * 60
        && o.Pairing.TicketSeconds is >= 10 and <= 600
        && o.Pairing.UndoMinutes is >= 1 and <= 24 * 60
        && o.Pairing.MaxWaitSeconds is >= 0 and <= 60
        && o.PcFilesIdleMinutes is >= 1 and <= 60
        && o.TokenCacheSeconds >= 0
        && o.TokenFailureLimit >= 1
        && o.TokenFailureWindowSeconds is >= 1 and <= 3600
        && o.OutageReserveMinutes is >= 1 and <= 24 * 60;
}
