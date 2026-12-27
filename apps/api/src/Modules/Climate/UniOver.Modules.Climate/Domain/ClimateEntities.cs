namespace UniOver.Modules.Climate.Domain;

/// <summary>A conta do fabricante de uma pessoa: uma por conta daqui. O token só existe cifrado.</summary>
public sealed class ClimateConnection
{
    public Guid UserId { get; set; }

    /// <summary>País da conta no fabricante, em duas letras maiúsculas: decide a região da nuvem.</summary>
    public string Country { get; set; } = string.Empty;

    /// <summary>O identificador deste cliente no fabricante, gerado aqui e estável enquanto a conexão existir.</summary>
    public string ClientId { get; set; } = string.Empty;

    public byte[] Token { get; set; } = [];

    /// <summary>O preço do kWh que a pessoa informou; nulo sem ele.</summary>
    public decimal? KwhPrice { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset UpdatedAt { get; set; }
}

/// <summary>O id opaco de um aparelho: o do fabricante nunca sai da API.</summary>
public sealed class ClimateUnitId
{
    public const int MakerIdMaxLength = 200;

    public Guid Id { get; set; }

    public Guid UserId { get; set; }

    public string MakerId { get; set; } = string.Empty;

    /// <summary>O nome na última leitura do consumo; nulo antes dela e depois que o aparelho sai da conta do fabricante.</summary>
    public string? Name { get; set; }

    /// <summary>Se o aparelho conta o consumo; nulo enquanto o fabricante não respondeu.</summary>
    public bool? EnergySupported { get; set; }

    /// <summary>O último dia de consumo já pedido, com ou sem dado.</summary>
    public DateOnly? EnergyReadUntil { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
}
