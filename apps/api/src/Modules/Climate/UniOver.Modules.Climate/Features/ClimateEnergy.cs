using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Climate.Domain;
using UniOver.Modules.Climate.Infrastructure;
using UniOver.Modules.Climate.Persistence;
using UniOver.Modules.Identity.Contracts;

namespace UniOver.Modules.Climate.Features;

/// <param name="Price">O preço do kWh que a pessoa informou; nulo sem ele e para o que ela só recebe. A conta em dinheiro é da tela.</param>
/// <param name="Permission"><c>missing</c> quando o token da própria pessoa não tem a permissão de consumo; senão nulo.</param>
public sealed record ClimateEnergyResponse(decimal? Price, string? Permission, IReadOnlyList<ClimateUnitEnergyResponse> Units);

/// <param name="Supported">Se o aparelho conta o consumo; nulo enquanto o fabricante não respondeu isso.</param>
/// <param name="MonthWh">A soma dos dias guardados deste mês; nulo quando não há nenhum, que não é o mesmo que zero.</param>
/// <param name="Days">Os dias guardados deste mês e do anterior, do mais antigo ao mais novo.</param>
/// <param name="ReadUntil">O último dia já pedido ao fabricante; nulo antes da primeira resposta.</param>
public sealed record ClimateUnitEnergyResponse(
    string Id,
    string Name,
    bool? Supported,
    decimal? MonthWh,
    decimal? PreviousMonthWh,
    IReadOnlyList<ClimateEnergyDayResponse> Days,
    DateOnly? ReadUntil);

public sealed record ClimateEnergyDayResponse(DateOnly Day, decimal Wh);

/// <param name="Price">De 0,01 a 10, com até quatro casas; nulo apaga.</param>
public sealed record ClimateEnergyPriceRequest(decimal? Price);

/// <summary>
/// O consumo por aparelho e dia. O fabricante só é chamado na primeira leitura de cada dia, uma vez por aparelho, e só pelos dias
/// que já acabaram: o que foi guardado continua valendo quando ele não responde.
/// </summary>
internal sealed class ClimateEnergy(
    ClimateDbContext db,
    IClimateEnergyProvider provider,
    ClimateService climate,
    ClimateFamily family,
    ClimateAccounts accounts,
    ClimateTokenKeys keys,
    IOptions<ClimateModuleOptions> options,
    TimeProvider time)
{
    private const int MonthsKept = 13;

    /// <summary>The units the account uses, its own and the received ones. The price and the permission are of its own connection.</summary>
    public async Task<ClimateEnergyResponse> ReadAsync(Guid userId, CancellationToken cancellationToken)
    {
        var answer = new ClimateEnergyResponse(null, null, []);
        foreach (var reach in await family.OfAsync(userId, cancellationToken))
        {
            var read = await ReadAsync(reach, cancellationToken);
            answer = (reach.IsOwn ? read : answer) with { Units = [.. answer.Units, .. read.Units] };
        }

        return answer;
    }

    private async Task<ClimateEnergyResponse> ReadAsync(ClimateReach reach, CancellationToken cancellationToken)
    {
        var holderId = reach.HolderId;
        var memory = accounts.Of(holderId);
        if (memory.Connection == ClimateConnections.None
            && !await db.Units.AnyAsync(u => u.UserId == holderId && u.Name != null, cancellationToken))
        {
            // Ninguém abriu os aparelhos desta conta ainda: a leitura comum os encontra.
            await climate.ReadHolderAsync(holderId, cancellationToken);
        }

        using var turn = await memory.EnterAsync(cancellationToken);
        if (await db.Connections.AsNoTracking().SingleOrDefaultAsync(c => c.UserId == holderId, cancellationToken) is not { } connection)
        {
            return new(null, null, []);
        }

        var units = await db.Units.Where(u => u.UserId == holderId).OrderBy(u => u.Id).ToListAsync(cancellationToken);
        KeepNames(memory, units);
        units.RemoveAll(u => u.Name is null);

        var now = time.GetUtcNow();
        var today = DateOnly.FromDateTime(now.ToOffset(TimeSpan.FromMinutes(options.Value.DayOffsetMinutes)).DateTime);
        var pending = units.Where(u => u.EnergySupported != false && (u.EnergyReadUntil is not { } until || until < today.AddDays(-1))).ToList();
        if (pending.Count > 0 && now >= memory.BusyUntil && now >= memory.EnergyAfter
            && await keys.OpenAsync(connection, cancellationToken) is { } token)
        {
            await AskAsync(memory, holderId, new ClimateAccount(token, connection.Country, connection.ClientId), pending, today, cancellationToken);
        }

        await db.SaveChangesAsync(cancellationToken);
        var end = time.GetUtcNow();
        units.RemoveAll(u => !reach.Covers(u.Id, end));
        return new(connection.KwhPrice, memory.EnergyDenied ? "missing" : null, await SumAsync(units, today, cancellationToken));
    }

    /// <returns>Falso sem uma conta conectada: o preço fica com a conexão.</returns>
    public async Task<bool> SetPriceAsync(Guid userId, decimal? price, CancellationToken cancellationToken)
    {
        using var turn = await accounts.Of(userId).EnterAsync(cancellationToken);
        return await db.Connections.Where(c => c.UserId == userId)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.KwhPrice, price), cancellationToken) > 0;
    }

    /// <summary>O nome fica gravado para o consumo aparecer sem outra leitura; quem saiu da conta do fabricante fica sem nome.</summary>
    internal static void KeepNames(ClimateAccountMemory memory, List<ClimateUnitId> units)
    {
        if (memory.Connection == ClimateConnections.Ok || memory.Units.Count > 0)
        {
            foreach (var unit in units)
            {
                unit.Name = memory.Units.FirstOrDefault(known => known.Id == unit.Id)?.Name;
            }
        }
    }

    private async Task AskAsync(
        ClimateAccountMemory memory,
        Guid userId,
        ClimateAccount account,
        List<ClimateUnitId> units,
        DateOnly today,
        CancellationToken cancellationToken)
    {
        var oldest = today.AddMonths(-MonthsKept);
        var until = today.AddDays(-1);
        var ids = units.Select(u => u.Id).ToList();
        await db.EnergyDays.Where(d => d.Day < oldest && db.Units.Any(u => u.Id == d.UnitId && u.UserId == userId)).ExecuteDeleteAsync(cancellationToken);
        var last = await db.EnergyDays.Where(d => ids.Contains(d.UnitId)).GroupBy(d => d.UnitId)
            .ToDictionaryAsync(g => g.Key, g => g.Max(d => d.Day), cancellationToken);

        // O último dia guardado entra de novo: o fabricante pode ter terminado de contá-lo depois.
        var statuses = await Task.WhenAll(units.Select(async unit =>
        {
            var from = last.TryGetValue(unit.Id, out var kept) ? kept : MonthOf(today).AddMonths(-1);
            var (status, days) = await AskUnitAsync(account, unit, from < until ? from : until, until, cancellationToken);
            return (Unit: unit, Status: status, Days: days);
        }));

        foreach (var (unit, _, days) in statuses.Where(s => s.Days is not null))
        {
            DateOnly[] dates = [.. days!.Keys];
            decimal[] wh = [.. days.Values];
            await db.Database.ExecuteSqlAsync(
                $"INSERT INTO climate.energy_days (unit_id, day, wh) SELECT {unit.Id}, d.day, d.wh FROM unnest({dates}, {wh}) AS d (day, wh) ON CONFLICT (unit_id, day) DO UPDATE SET wh = excluded.wh",
                cancellationToken);
            unit.EnergyReadUntil = until;
        }

        Remember(memory, [.. statuses.Select(s => s.Status)], today);
    }

    /// <summary>O perfil de consumo é pedido uma vez na vida do aparelho; os dias, numa chamada só.</summary>
    private async Task<(ClimateStatus Status, IReadOnlyDictionary<DateOnly, decimal>? Days)> AskUnitAsync(
        ClimateAccount account, ClimateUnitId unit, DateOnly from, DateOnly until, CancellationToken cancellationToken)
    {
        if (unit.EnergySupported is null)
        {
            var (status, counts) = await provider.CountsEnergyAsync(account, unit.MakerId, cancellationToken);
            if (status != ClimateStatus.Ok)
            {
                return (status, null);
            }

            unit.EnergySupported = counts;
        }

        if (unit.EnergySupported == false)
        {
            return (ClimateStatus.Ok, null);
        }

        var usage = await provider.UsageAsync(account, unit.MakerId, from, until, cancellationToken);
        return (usage.Status, usage.Value);
    }

    /// <summary>O que as respostas dizem da conta: até quando não chamar de novo, e se falta a permissão.</summary>
    private void Remember(ClimateAccountMemory memory, IReadOnlyCollection<ClimateStatus> statuses, DateOnly today)
    {
        var pause = time.GetUtcNow().AddSeconds(options.Value.BusySeconds);
        memory.EnergyDenied = statuses.Contains(ClimateStatus.NotAllowed);
        if (statuses.Contains(ClimateStatus.Busy))
        {
            memory.MarkBusy(pause);
        }
        else if (statuses.Contains(ClimateStatus.TokenRefused))
        {
            memory.Set(ClimateConnections.Refused, []);
        }

        // Sem a permissão, só um token novo ou outro dia muda a resposta.
        memory.EnergyAfter = memory.EnergyDenied
            ? new DateTimeOffset(today.AddDays(1), TimeOnly.MinValue, TimeSpan.FromMinutes(options.Value.DayOffsetMinutes))
            : statuses.All(s => s == ClimateStatus.Ok) ? default : pause;
    }

    private async Task<IReadOnlyList<ClimateUnitEnergyResponse>> SumAsync(
        List<ClimateUnitId> units, DateOnly today, CancellationToken cancellationToken)
    {
        var month = MonthOf(today);
        var previous = month.AddMonths(-1);
        var ids = units.Select(u => u.Id).ToList();
        var kept = (await db.EnergyDays.AsNoTracking()
            .Where(d => ids.Contains(d.UnitId) && d.Day >= previous)
            .OrderBy(d => d.Day)
            .ToListAsync(cancellationToken)).ToLookup(d => d.UnitId);
        return [.. units.Select(unit => new ClimateUnitEnergyResponse(
            unit.Id.ToString(),
            unit.Name!,
            unit.EnergySupported,
            Sum(kept[unit.Id].Where(d => d.Day >= month)),
            Sum(kept[unit.Id].Where(d => d.Day < month)),
            [.. kept[unit.Id].Select(d => new ClimateEnergyDayResponse(d.Day, d.Wh))],
            unit.EnergyReadUntil))];
    }

    private static decimal? Sum(IEnumerable<ClimateEnergyDay> days) => days.Aggregate((decimal?)null, (sum, day) => (sum ?? 0) + day.Wh);

    private static DateOnly MonthOf(DateOnly day) => new(day.Year, day.Month, 1);
}

/// <summary>
/// Uma conta removida não volta, e quem perde o módulo não o usa mais: a conexão sai, e com ela o token, os ids, o consumo e o preço. A
/// pausa usa o aviso da remoção e não apaga nada, porque a conta pausada continua na lista de quem usa o módulo.
/// </summary>
/// <remarks>
/// The limits of use send <see cref="UserAccessChangeKind.ModuleRemoved"/> too, with the permission still stored, so it is read again. That
/// reading also refuses a paused account, which is right here: a pause alone does not send the notice, and the limits do not cover this module.
/// </remarks>
internal sealed class ClimateAccountListener(ClimateService climate, IAccountRoleDirectory directory) : IUserAccessListener
{
    public async Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(change);
        var gone = change.Kind switch
        {
            UserAccessChangeKind.AccountDisabled =>
                (await directory.ListWithModuleAsync(ClimateAccess.Module, cancellationToken)).All(a => a.UserId != change.UserId),
            UserAccessChangeKind.ModuleRemoved when change.Module == ClimateAccess.Module =>
                !await directory.KeepsModuleAsync(change.UserId, ClimateAccess.Module, cancellationToken),
            _ => false,
        };
        if (gone)
        {
            await climate.DisconnectAsync(change.UserId, cancellationToken);
        }
    }
}

internal static class ClimateEnergyEndpoints
{
    private const decimal MinPrice = 0.01m;
    private const decimal MaxPrice = 10;
    private const int PriceDecimals = 4;

    public static void MapClimateEnergy(this IEndpointRouteBuilder group)
    {
        group.MapGet("/energy", ReadAsync)
            .RequireAuthorization(ClimateAccess.Policy)
            .Produces<ClimateEnergyResponse>();
        group.MapPut("/energy/price", SetPriceAsync)
            .RequireAuthorization(ClimateAccess.Policy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .AddEndpointFilter<ClimateHolderFilter>()
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static async Task<IResult> ReadAsync(ICurrentUser current, ClimateEnergy energy, CancellationToken cancellationToken) =>
        current.UserId is { } userId
            ? TypedResults.Ok(await energy.ReadAsync(userId, cancellationToken))
            : ClimateProblems.Unauthenticated();

    private static async Task<IResult> SetPriceAsync(
        ClimateEnergyPriceRequest request, ICurrentUser current, ClimateEnergy energy, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return ClimateProblems.Unauthenticated();
        }

        if (request.Price is { } price && (price is < MinPrice or > MaxPrice || decimal.Round(price, PriceDecimals) != price))
        {
            return ClimateProblems.Invalid("price", "Use de 0,01 a 10, com até quatro casas decimais.");
        }

        return await energy.SetPriceAsync(userId, request.Price, cancellationToken)
            ? TypedResults.NoContent()
            : ClimateProblems.NoConnection();
    }
}
