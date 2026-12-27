namespace UniOver.Modules.Climate.Infrastructure;

/// <summary>O consumo dos aparelhos de <see cref="SimulatedClimateProvider"/>: sempre o mesmo para o mesmo dia; um deles não conta.</summary>
internal sealed class SimulatedClimateEnergy : IClimateEnergyProvider
{
    public Task<(ClimateStatus Status, bool Counts)> CountsEnergyAsync(
        ClimateAccount account, string makerId, CancellationToken cancellationToken) =>
        Task.FromResult((ClimateStatus.Ok, makerId != "simples"));

    public Task<ClimateFetch<IReadOnlyDictionary<DateOnly, decimal>>> UsageAsync(
        ClimateAccount account, string makerId, DateOnly from, DateOnly until, CancellationToken cancellationToken) =>
        Task.FromResult(new ClimateFetch<IReadOnlyDictionary<DateOnly, decimal>>(
            ClimateStatus.Ok,
            Enumerable.Range(from.DayNumber, until.DayNumber - from.DayNumber + 1)
                .ToDictionary(DateOnly.FromDayNumber, day => 800m + (day * 37 % 11 * 150) + (makerId.Length * 40))));
}
