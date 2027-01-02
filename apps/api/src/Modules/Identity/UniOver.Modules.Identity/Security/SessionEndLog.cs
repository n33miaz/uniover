using Microsoft.Extensions.Logging;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.SessionEnds;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// Motivos do log "Session ended" que não vêm de <see cref="RevokeReasons"/> nem de uma recusa de recuperação
/// (<c>RecoveryDenials</c>). A lista inteira, com o que cada um quer dizer, está no README do módulo.
/// </summary>
internal static class SessionEndReasons
{
    /// <summary>O pedido veio sem cookie: visitante que nunca entrou, ou aparelho que perdeu o cookie.</summary>
    public const string NoCookie = "no-cookie";

    /// <summary>O cookie não é de nenhuma sessão guardada (família já apagada pela limpeza, ou valor inválido).</summary>
    public const string UnknownToken = "unknown-token";

    /// <summary>Sem uso pela janela deslizante inteira.</summary>
    public const string Expired = "expired";

    /// <summary>A sessão chegou ao teto absoluto.</summary>
    public const string AbsoluteLimit = "absolute-limit";

    /// <summary>A conta foi desativada ou deixou de existir.</summary>
    public const string AccountUnavailable = "account-unavailable";
}

/// <summary>
/// Uma linha por sessão que acabou, vista do aparelho: "Sair" ou a recusa que manda a pessoa para a tela de entrada. Leva o
/// motivo, a família do navegador, o aparelho e se o app está instalado; nunca conta, IP, token nem o <c>User-Agent</c> inteiro. Os
/// mesmos quatro campos entram na contagem do dia (<see cref="SessionEndCounter"/>), com o log ligado ou não.
/// </summary>
internal sealed partial class SessionEndLog(ILogger<SessionEndLog> logger, SessionEndCounter counter)
{
    private const string Unknown = "unknown";

    public void Write(string? reason, ClientInfo client)
    {
        ArgumentNullException.ThrowIfNull(client);
        var installed = client.Installed switch { true => "yes", false => "no", null => Unknown };
        var browser = BrowserFamily(client.UserAgent);
        counter.Add(reason ?? Unknown, browser, client.Platform ?? Unknown, installed);
        SessionEnded(reason ?? Unknown, browser, client.Platform ?? Unknown, installed);
    }

    /// <summary>
    /// Sem um cookie conhecido, o aparelho que ainda vai provar a chave não perdeu a sessão: quem escreve a linha é a prova, se ela
    /// também for recusada.
    /// </summary>
    public void WriteUnlessProving(string? reason, ClientInfo client)
    {
        ArgumentNullException.ThrowIfNull(client);
        if (!client.WillProveDevice || reason is not (SessionEndReasons.NoCookie or SessionEndReasons.UnknownToken))
        {
            Write(reason, client);
        }
    }

    /// <summary>
    /// A família do navegador, de uma lista fechada. O app instalado no iPhone não se apresenta como Safari, mas é o mesmo
    /// WebKit: conta como <c>safari</c>, e quem o separa é <c>installed</c>.
    /// </summary>
    internal static string BrowserFamily(string? userAgent)
    {
        if (string.IsNullOrWhiteSpace(userAgent))
        {
            return Unknown;
        }

        // A ordem importa: quase todos se dizem também Chrome e Safari.
        (string Mark, string Family)[] marks =
        [
            ("Edg", "edge"), ("OPR/", "opera"), ("SamsungBrowser/", "samsung"), ("FxiOS/", "firefox"), ("Firefox/", "firefox"),
            ("CriOS/", "chrome"), ("Chrome/", "chrome"), ("AppleWebKit/", "safari"),
        ];
        return marks.FirstOrDefault(m => userAgent.Contains(m.Mark, StringComparison.Ordinal)).Family ?? "other";
    }

    [LoggerMessage(
        EventId = 40, EventName = "SessionEnded", Level = LogLevel.Information,
        Message = "Session ended: reason={Reason} browser={Browser} platform={Platform} installed={Installed}")]
    private partial void SessionEnded(string reason, string browser, string platform, string installed);
}
