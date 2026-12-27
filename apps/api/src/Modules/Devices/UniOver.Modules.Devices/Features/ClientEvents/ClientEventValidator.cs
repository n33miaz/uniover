using System.Text.RegularExpressions;

namespace UniOver.Modules.Devices.Features.ClientEvents;

/// <summary>
/// Confere cada ocorrência contra formas fixas. O app já limpa tudo antes de mandar, mas a API não confia nele: o que não tem a
/// forma esperada é descartado (a ocorrência inteira, nunca "consertada"), e nenhum campo aceita texto livre.
/// </summary>
internal static partial class ClientEventValidator
{
    private static readonly HashSet<string> Kinds = new(StringComparer.Ordinal) { "client-error", "http-failure", "command-failure", "command-slow", "csp-violation" };
    private static readonly HashSet<string> Modules = new(StringComparer.Ordinal) { "tv", "pc", "training", "app" };
    private static readonly HashSet<string> Transports = new(StringComparer.Ordinal) { "cloud", "direct" };
    private static readonly HashSet<string> Visibilities = new(StringComparer.Ordinal) { "visible", "hidden" };

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9_.:-]{0,47}$", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex CodePattern();

    [GeneratedRegex("^[A-Za-z0-9-]{8,64}$", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex TracePattern();

    // Caminho: só barras e trechos no alfabeto seguro (os identificadores já chegam como ":id"); nada de query, espaço ou acento.
    [GeneratedRegex("^/[A-Za-z0-9_.:/-]{0,119}$", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex RoutePattern();

    [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9.+_-]{0,39}$", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 200)]
    private static partial Regex VersionPattern();

    /// <summary>A ocorrência conferida, ou <c>null</c> se qualquer campo estiver fora da forma.</summary>
    public static ValidClientEvent? Validate(ClientEventItem item)
    {
        ArgumentNullException.ThrowIfNull(item);
        try
        {
            if (item.Id is not { } id || id == Guid.Empty
                || item.At is not { } at
                || item.Kind is not { } kind || !Kinds.Contains(kind)
                || item.Module is not { } module || !Modules.Contains(module)
                || item.Visibility is not { } visibility || !Visibilities.Contains(visibility)
                || item.Route is not { } route || !RoutePattern().IsMatch(route))
            {
                return null;
            }

            if (!IsOptional(item.Code, static c => CodePattern().IsMatch(c))
                || !IsOptional(item.TraceId, static t => TracePattern().IsMatch(t))
                || !IsOptional(item.Transport, static t => Transports.Contains(t))
                || !IsOptional(item.Api, static a => RoutePattern().IsMatch(a))
                || !IsOptional(item.Version, static v => VersionPattern().IsMatch(v))
                || item.Status is < 0 or > 599)
            {
                return null;
            }

            return new ValidClientEvent(
                id, at, kind, module, item.Code, item.Status, item.TraceId, item.Transport, visibility, route, item.Api, item.Version, item.Grace == true);
        }
        catch (RegexMatchTimeoutException)
        {
            return null;
        }
    }

    private static bool IsOptional(string? value, Func<string, bool> accepts) => value is null || accepts(value);
}

/// <summary>Uma ocorrência já conferida, pronta para gravar.</summary>
internal sealed record ValidClientEvent(
    Guid EventId,
    DateTimeOffset At,
    string Kind,
    string Module,
    string? Code,
    int? Status,
    string? TraceId,
    string? Transport,
    string Visibility,
    string Route,
    string? Api,
    string? Version,
    bool Grace);
