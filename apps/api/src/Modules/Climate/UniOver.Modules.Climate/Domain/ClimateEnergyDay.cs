namespace UniOver.Modules.Climate.Domain;

/// <summary>Quanto um aparelho gastou em um dia que já acabou, em Wh, como o fabricante contou.</summary>
public sealed class ClimateEnergyDay
{
    public Guid UnitId { get; set; }

    public DateOnly Day { get; set; }

    public decimal Wh { get; set; }
}
