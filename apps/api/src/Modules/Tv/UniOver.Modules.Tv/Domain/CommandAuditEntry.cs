using UniOver.SharedKernel;

namespace UniOver.Modules.Tv.Domain;

/// <summary>IP e User-Agent da requisição, entregues aos handlers pelo endpoint (o handler não toca no HttpContext).</summary>
public sealed record ClientInfo(string? Ip, string? UserAgent);

/// <summary>Nomes estáveis dos comandos na trilha de auditoria.</summary>
public static class TvCommandNames
{
    public const string Key = "tv.key";
    public const string Text = "tv.text";
    public const string AppLaunch = "tv.app.launch";
    public const string Wake = "tv.wake";
    public const string AppsRefresh = "tv.apps.refresh";
    public const string Add = "tv.add";
    public const string Remove = "tv.remove";

    /// <summary>Alguém com a permissão de editar atalhos mudou a ordem deles: não vai à TV, mas é uma ação que a trilha guarda.</summary>
    public const string ShortcutsReorder = "tv.shortcuts.reorder";

    /// <summary>Alguém com a permissão de editar atalhos renomeou ou escondeu um: o detalhe leva só os códigos dos campos, nunca o nome novo.</summary>
    public const string ShortcutUpdate = "tv.shortcut.update";
    public const string PowerOff = "tv.power-off";

    /// <summary>Alguém tocou para abrir na TV a tela de rede ou as configurações. O detalhe é a tela (<c>WIFI</c> ou <c>SETTINGS</c>).</summary>
    public const string SettingsOpen = "tv.settings.open";

    /// <summary>Alguém trocou a entrada da TV. O detalhe é o id da entrada, nunca o nome que a TV dá a ela.</summary>
    public const string InputSelect = "tv.input.select";
    public const string PowerSchedule = "tv.power-schedule";
    public const string Cleanup = "tv.cleanup";

    /// <summary>Alguém pediu que a TV Samsung mostre de novo o aviso "Permitir" do UniOver (o agente nunca o faz sozinho).</summary>
    public const string PermissionRequest = "tv.permission.request";

    /// <summary>Alguém confirmou no app que o aparelho que responde agora no endereço da TV é a mesma TV (o MAC mudou), e o agente refez o registro do ADB. O agente nunca o faz sozinho.</summary>
    public const string AdbRebind = "tv.adb.rebind";

    /// <summary>O dono pediu o pareamento da Android TV (passo <c>start</c>: mostrar o código; <c>finish</c>: entregar o digitado; <c>cancel</c>: desistir). O código nunca entra na trilha.</summary>
    public const string Pair = "tv.pair";

    /// <summary>O administrador pediu ao agente que procure TVs compatíveis na rede dele (ao adicionar uma TV).</summary>
    public const string Discover = "tv.discover";

    /// <summary>O administrador escolheu uma TV achada na rede; o agente do PC passa a controlá-la.</summary>
    public const string Select = "tv.select";

    /// <summary>The owner began to give a PC the permission that the phone has on the TV, and then sent it, sealed. Only the outcome is kept.</summary>
    public const string AccessBegin = "tv.access.begin";
    public const string AccessPut = "tv.access.put";

    /// <summary>The PC had to drop that permission: <c>pending</c> while it did not confirm. Also when nobody asked, because the giver lost the TV or the PC.</summary>
    public const string AccessDrop = "tv.access.drop";

    // TV Livre: cada passo é um comando próprio (e isolado) para a TV, e a trilha guarda quem o mandou. O detalhe é a
    // revisão aplicada ou a contagem de apps, nunca o conteúdo da configuração. Os pedaços da foto não entram: um
    // pedido de aplicar com foto são até 16 mensagens, e só o apply (ou a falha de um pedaço) deixa linha.
    public const string LivreRefresh = "tv.livre.refresh";
    public const string LivreInstall = "tv.livre.install";
    public const string LivreApply = "tv.livre.apply";
    public const string LivreSetHome = "tv.livre.set-home";
    public const string LivreRestore = "tv.livre.restore";
    public const string LivreSetApps = "tv.livre.set-apps";
    public const string LivreSleep = "tv.livre.sleep";

    /// <summary>O administrador ligou ou desligou, numa TV, o fechamento de apps em segundo plano da limpeza: não vai à TV, mas muda o que o agente pode fazer. O detalhe é o novo valor.</summary>
    public const string CleanupSetting = "tv.cleanup.setting";

    /// <summary>O administrador trocou o computador que controla a TV: não vai à TV, mas redireciona o controle e a trilha guarda quem fez. O detalhe é o computador novo.</summary>
    public const string ConfigBind = "tv.config.bind";

    /// <summary>
    /// Anotação, e não comando: a trilha de um usuário bateu no teto diário de linhas e parou de registrar até o dia
    /// seguinte (os comandos continuam funcionando). Há uma só por usuário e por dia; o detalhe é o teto (<c>limit=N</c>).
    /// Não entra no histórico curto de comandos da TV: só na trilha do administrador.
    /// </summary>
    public const string AuditLimit = "tv.audit.limit";

    /// <summary>O administrador criou uma chave para os Atalhos do iPhone: dá poder de comando a quem a tiver, então a trilha nunca a corta. O detalhe é o nome da chave.</summary>
    public const string SiriTokenCreate = "tv.siri.create";

    /// <summary>O administrador revogou uma chave dos Atalhos do iPhone. O detalhe é o nome da chave.</summary>
    public const string SiriTokenRevoke = "tv.siri.revoke";

    /// <summary>The owner created or revoked a link that shares the TV, or an account accepted one. The detail is the id of the link, never the secret.</summary>
    public const string ShareCreate = "tv.share.create";
    public const string ShareRevoke = "tv.share.revoke";
    public const string ShareAccept = "tv.share.accept";

    /// <summary>An account got or lost the use of a TV, one entry per person. The detail is the id of that account, the source of the access and who gave it.</summary>
    public const string MemberAdd = "tv.member.add";
    public const string MemberRemove = "tv.member.remove";

    /// <summary>Uma chave dos Atalhos pediu o que não tinha direito (ação fora da lista, outra TV ou permissão perdida). O detalhe é a ação pedida e o motivo.</summary>
    public const string SiriDenied = "tv.siri.denied";
}

/// <summary>
/// Uma linha da trilha de auditoria: quem mandou, de onde, para qual agente, o quê e o resultado. Do texto digitado
/// guarda só o tamanho (nunca o conteúdo, que pode ser uma senha).
/// </summary>
public sealed class CommandAuditEntry
{
    public const int AgentMax = 40;
    public const int CommandMax = 30;
    public const int DetailMax = 255;
    public const int ErrorCodeMax = 40;
    public const int IpMax = 64;
    public const int UserAgentMax = 256;

    // Para o EF Core materializar a linha.
    private CommandAuditEntry()
    {
    }

    public Guid Id { get; private set; }

    public Guid UserId { get; private set; }

    /// <summary>TV a que a ação pertence; a trilha continua sem FK porque a exclusão da TV não apaga auditoria.</summary>
    public Guid TvId { get; private set; }

    /// <summary>Nulo quando nenhum agente está configurado para controlar a TV.</summary>
    public string? AgentId { get; private set; }

    public string Command { get; private set; } = string.Empty;

    /// <summary>A tecla ou o pacote do app; do texto digitado, só <c>length=N</c>.</summary>
    public string? Detail { get; private set; }

    public bool Ok { get; private set; }

    public string? ErrorCode { get; private set; }

    public int? LatencyMs { get; private set; }

    public string? Ip { get; private set; }

    public string? UserAgent { get; private set; }

    public DateTimeOffset OccurredAt { get; private set; }

    public static CommandAuditEntry Create(
        Guid userId,
        string? agentId,
        string command,
        string? detail,
        bool ok,
        string? errorCode,
        int? latencyMs,
        ClientInfo client,
        DateTimeOffset occurredAt,
        Guid tvId = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(command);
        ArgumentNullException.ThrowIfNull(client);

        return new CommandAuditEntry
        {
            Id = IdGenerator.NewId(),
            UserId = userId,
            TvId = tvId,
            AgentId = Truncate(agentId, AgentMax),
            Command = Truncate(command, CommandMax)!,
            Detail = Truncate(detail, DetailMax),
            Ok = ok,
            ErrorCode = Truncate(errorCode, ErrorCodeMax),
            LatencyMs = latencyMs,
            Ip = Truncate(client.Ip, IpMax),
            UserAgent = Truncate(client.UserAgent, UserAgentMax),
            OccurredAt = occurredAt,
        };
    }

    // IP e User-Agent vêm do cliente e não podem inflar a tabela.
    private static string? Truncate(string? value, int max) =>
        value is null ? null : value.Length <= max ? value : value[..max];
}
