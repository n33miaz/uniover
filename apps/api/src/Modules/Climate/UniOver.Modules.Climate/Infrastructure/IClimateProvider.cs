using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Infrastructure;

internal enum ClimateStatus
{
    Ok,
    TokenRefused,

    /// <summary>The account has not accepted the terms of the maker.</summary>
    TermsPending,
    Offline,
    Busy,
    NotSupported,
    Failed,

    /// <summary>O token vale, mas não tem a permissão desta chamada.</summary>
    NotAllowed,
}

internal sealed record ClimateFetch<T>(ClimateStatus Status, T? Value = null)
    where T : class;

/// <summary>A conta com que se fala com o fabricante. Classe, e não registro: um registro escreveria o token no <c>ToString</c>.</summary>
internal sealed class ClimateAccount(string token, string country, string clientId)
{
    public string Token { get; } = token;

    public string Country { get; } = country;

    public string ClientId { get; } = clientId;
}

internal sealed record ListedUnit(string MakerId, string Name);

/// <summary>Quem fala com os aparelhos. Nenhuma falha vira exceção nem carrega a mensagem do fabricante: só um estado.</summary>
internal interface IClimateProvider
{
    /// <summary>Se o fabricante atende o país.</summary>
    bool CanServe(string country);

    Task<ClimateFetch<IReadOnlyList<ListedUnit>>> ListAsync(ClimateAccount account, CancellationToken cancellationToken);

    Task<ClimateFetch<ClimateProfile>> ProfileAsync(ClimateAccount account, string makerId, CancellationToken cancellationToken);

    Task<ClimateFetch<ClimateState>> StateAsync(
        ClimateAccount account, string makerId, ClimateProfile profile, CancellationToken cancellationToken);

    Task<ClimateStatus> SendAsync(ClimateAccount account, string makerId, ClimateOrder order, CancellationToken cancellationToken);
}
