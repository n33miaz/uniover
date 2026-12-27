using UniOver.Modules.Climate.Domain;

namespace UniOver.Modules.Climate.Features;

/// <param name="Connection"><c>none</c>, <c>ok</c>, <c>refused</c> (o token não vale mais) ou <c>busy</c> (o fabricante não atende agora).</param>
public sealed record ClimateUnitsResponse(string Connection, IReadOnlyList<ClimateUnitResponse> Units);

public sealed record ClimateUnitResponse(string Id, string Name, bool Online, ClimateStateResponse State, ClimateAbilitiesResponse Can);

/// <summary>Nulo é "o aparelho não diz".</summary>
public sealed record ClimateStateResponse(
    bool Power, string? Mode, decimal? Target, decimal? Current, string? Fan, int? OffInMinutes, DateTimeOffset ReadAt);

/// <summary>O que este aparelho aceita agora. Sem faixa de temperatura no modo atual, os três limites vêm nulos.</summary>
public sealed record ClimateAbilitiesResponse(
    IReadOnlyList<string> Modes, IReadOnlyList<string> Fan, decimal? Min, decimal? Max, decimal? Step, bool OffTimer)
{
    internal static ClimateAbilitiesResponse From(ClimateProfile? profile, string? mode)
    {
        var target = profile?.TargetFor(mode);
        return new([.. profile?.Modes.Keys ?? []], [.. profile?.Fans.Keys ?? []], target?.Min, target?.Max, target?.Step, profile?.OffTimer is not null);
    }
}

/// <summary>Só o que veio muda; ao menos um campo é obrigatório.</summary>
public sealed record ClimateChangeRequest(bool? Power, string? Mode, decimal? Target, string? Fan);

public sealed record ClimateOffTimerRequest(int Minutes);

/// <summary>Classe, e não registro: um registro escreveria o token no <c>ToString</c>.</summary>
public sealed class ClimateConnectionRequest
{
    public string? Token { get; init; }

    public string? Country { get; init; }
}
