using Microsoft.Extensions.Hosting;

namespace UniOver.Modules.Climate;

public enum ClimateProviderKind
{
    /// <summary>A nuvem oficial do fabricante (ThinQ Connect).</summary>
    Official = 0,

    /// <summary>Aparelhos de mentira em memória, para desenvolver a tela. Recusado fora de Development e Testing.</summary>
    Simulated = 1,
}

/// <summary>Tudo que é ajustável do módulo, em <c>Modules:Climate</c>.</summary>
public sealed class ClimateModuleOptions
{
    public const string SectionName = "Modules:Climate";

    /// <summary>Desligado, toda rota responde 404. O <c>appsettings.json</c> do Host liga o módulo (ver <c>docs/plans/air-conditioner.md</c>).</summary>
    public bool Enabled { get; set; }

    public ClimateProviderKind Provider { get; set; }

    /// <summary>O valor do cabeçalho <c>x-api-key</c>. Em branco, vale o que o SDK público do fabricante distribui a todos.</summary>
    public string ApiKey { get; set; } = string.Empty;

    /// <summary>Chave que cifra os tokens: 32 bytes em base64. Em branco, o servidor cria uma e a guarda cifrada no schema do módulo.</summary>
    public string TokenKey { get; set; } = string.Empty;

    /// <summary>
    /// Draws another key when the stored one cannot be opened, for a signing key that was lost for good: every person connects again. Off,
    /// the module waits for the right key. Turn it off again after the use.
    /// </summary>
    public bool ReplaceUnreadableKey { get; set; }

    /// <summary>Por quanto tempo uma leitura responde às seguintes, por conta.</summary>
    public int CacheSeconds { get; set; } = 5;

    /// <summary>Quanto o módulo espera depois de o fabricante recusar por excesso de chamadas.</summary>
    public int BusySeconds { get; set; } = 60;

    /// <summary>Em que fuso um dia de consumo acaba, em minutos de UTC: o servidor não traz a lista de fusos.</summary>
    public int DayOffsetMinutes { get; set; } = -180;

    public static bool IsValid(ClimateModuleOptions options, IHostEnvironment environment)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(environment);
        return Enum.IsDefined(options.Provider)
            && (options.Provider != ClimateProviderKind.Simulated || environment.IsDevelopment() || environment.IsEnvironment("Testing"))
            && options.ApiKey.All(c => c is > ' ' and <= '~')
            && (options.TokenKey.Length == 0 || options.TryTokenKey() is not null)
            && options.CacheSeconds is >= 1 and <= 60
            && options.BusySeconds is >= 10 and <= 3600
            && options.DayOffsetMinutes is >= -14 * 60 and <= 14 * 60;
    }

    internal byte[]? TryTokenKey()
    {
        var key = new byte[32];
        return Convert.TryFromBase64String(TokenKey, key, out var written) && written == key.Length ? key : null;
    }
}
