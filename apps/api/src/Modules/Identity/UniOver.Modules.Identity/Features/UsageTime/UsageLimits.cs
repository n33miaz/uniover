using System.Globalization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Features.UsageTime;

/// <param name="Module"><c>module:tv</c> or <c>module:pc</c>.</param>
/// <param name="Days">The days with a limit; the others have none.</param>
internal sealed record ModuleLimits(string? Module, IReadOnlyList<UsageDayLimit>? Days);

/// <param name="Modules">The COMPLETE list wanted: a module that is not in it has no limit any more.</param>
/// <param name="TimeZone">IANA time zone of the days and hours; null keeps the one the account has.</param>
internal sealed record SetUsageLimitsRequest(IReadOnlyList<ModuleLimits>? Modules, string? TimeZone = null);

/// <param name="Minutes">How many more minutes the person has today.</param>
internal sealed record GiveExtraMinutesRequest(string? Module, int? Minutes);

/// <summary>Checks the limits that arrive. The errors never repeat what was received.</summary>
internal static class UsageLimitRules
{
    private static readonly string[] Names = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

    public static string NameOf(DayOfWeek day) => Names[(int)day];

    /// <summary>The rules by module, or null with the text of the first error.</summary>
    public static (IReadOnlyDictionary<string, IReadOnlyList<DayUsageRule>>? Limits, string? Error) Parse(
        IReadOnlyList<ModuleLimits>? modules, int maxRanges)
    {
        if (modules is null)
        {
            return (null, "Informe a lista de limites.");
        }

        var limits = new Dictionary<string, IReadOnlyList<DayUsageRule>>(StringComparer.Ordinal);
        foreach (var item in modules)
        {
            if (!UsageRules.CanLimit(item?.Module))
            {
                return (null, "Só a TV e o PC têm limite de tempo.");
            }

            var days = new List<DayUsageRule>();
            foreach (var day in item!.Days ?? [])
            {
                var (rule, error) = ParseDay(day, maxRanges);
                if (rule is null)
                {
                    return (null, error);
                }

                days.Add(rule);
            }

            if (days.DistinctBy(d => d.Day).Count() != days.Count || !limits.TryAdd(item.Module!, days))
            {
                return (null, "Há um dia ou um módulo repetido.");
            }
        }

        return (limits, null);
    }

    private static (DayUsageRule? Rule, string? Error) ParseDay(UsageDayLimit? day, int maxRanges)
    {
        var index = Array.IndexOf(Names, day?.Day);
        if (index < 0)
        {
            return (null, "Dia da semana inválido.");
        }

        if (day!.Minutes is < 0 or > UsageRules.DayMinutes)
        {
            return (null, "Os minutos do dia vão de 0 a 1440.");
        }

        var hours = day.Hours ?? [];
        if (hours.Count > maxRanges)
        {
            return (null, string.Create(CultureInfo.InvariantCulture, $"Use até {maxRanges} horários por dia."));
        }

        var ranges = new List<HourRange>();
        foreach (var range in hours)
        {
            // In order and apart: the first that ends after now is the one that decides.
            if (MinuteOf(range?.From) is not { } from || MinuteOf(range?.To) is not { } to || from >= to
                || (ranges.Count > 0 && from < ranges[^1].To))
            {
                return (null, "Os horários precisam estar em ordem, sem se cruzar, no formato 08:00.");
            }

            // Two that touch are one: nothing closes in between.
            if (ranges.Count > 0 && from == ranges[^1].To)
            {
                ranges[^1] = ranges[^1] with { To = to };
            }
            else
            {
                ranges.Add(new HourRange(from, to));
            }
        }

        return (new DayUsageRule((DayOfWeek)index, day.Minutes, ranges), null);
    }

    private static int? MinuteOf(string? clock) =>
        clock == "24:00" ? UsageRules.DayMinutes
        : TimeOnly.TryParseExact(clock, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var value) ? (value.Hour * 60) + value.Minute
        : null;
}

internal enum UsageChangeStatus
{
    Done,
    NotFound,
    Protected,

    /// <summary>The access of the person was revoked.</summary>
    Revoked,

    /// <summary>Extra minutes without a limit of minutes today: there is nothing to add to.</summary>
    NoMinutes,
}

internal sealed record UsageChange(UsageChangeStatus Status, PersonTime? Time = null);

/// <summary>Changes the time of use of a person, and shows it.</summary>
internal sealed class UsageLimitsHandler(
    IdentityDbContext db, LoginAuditWriter audit, AccessGrantsService grants, UsageGate gate, UsageTimeReader reader, TimeProvider time,
    IOptions<IdentityModuleOptions> options)
{
    public async Task<UsageChange> ReadAsync(Guid actorId, Guid personId, CancellationToken cancellationToken) =>
        StatusOf(await PeopleAuthority.CheckAsync(db, actorId, personId, cancellationToken)) is { } refused
            ? new UsageChange(refused)
            : await DescribeAsync(personId, cancellationToken);

    public async Task<UsageChange> SetAsync(
        Guid actorId, Guid personId, IReadOnlyDictionary<string, IReadOnlyList<DayUsageRule>> limits, string? timeZone, ClientInfo client,
        CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            var person = await AccountSessions.LockAccountAsync(db, personId, cancellationToken);
            if (await RefusalAsync(actorId, person, cancellationToken) is { } refused)
            {
                return new UsageChange(refused);
            }

            // A list without days is the same as no limit.
            var wanted = limits.Where(l => l.Value.Count > 0).OrderBy(l => l.Key, StringComparer.Ordinal).ToList();
            await db.UsageLimits.Where(l => l.UserId == personId).ExecuteDeleteAsync(cancellationToken);
            db.UsageLimits.AddRange(wanted.Select(l => UsageLimit.Create(personId, l.Key, l.Value, actorId, now)));
            if (timeZone is not null)
            {
                person!.SetTimeZone(timeZone);
            }

            audit.Add(
                actorId, AuditEvents.UsageLimitsChanged, client,
                $"{personId:N}|{(wanted.Count == 0 ? "none" : string.Join(',', wanted.Select(l => l.Key)))}");
            await db.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        Changed(personId);
        return await DescribeAsync(personId, cancellationToken);
    }

    /// <param name="requestKey">The idempotency key of the request: sent again with it, the minutes are given only once.</param>
    public async Task<UsageChange> GiveAsync(
        Guid actorId, Guid personId, string module, int minutes, Guid? requestKey, ClientInfo client, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        await using (var transaction = await db.Database.BeginTransactionAsync(cancellationToken))
        {
            var person = await AccountSessions.LockAccountAsync(db, personId, cancellationToken);
            if (await RefusalAsync(actorId, person, cancellationToken) is { } refused)
            {
                return new UsageChange(refused);
            }

            // The stored answer of the request may be missing (it failed after the commit), so the line itself says it was already made.
            Guid? id = requestKey is { } key ? UsageExtra.IdFor(actorId, key, personId, module, minutes) : null;
            if (id is null || !await db.UsageExtras.AnyAsync(e => e.Id == id, cancellationToken))
            {
                var today = UsageClock.DayOf(now, options.Value.Usage.ZoneOf(person!.TimeZone));
                var stored = await db.UsageLimits.AsNoTracking().SingleOrDefaultAsync(l => l.UserId == personId && l.Module == module, cancellationToken);
                if (stored is null || !UsageRules.Read(stored.DaysJson).Any(r => r.Day == today.DayOfWeek && r.Minutes is not null))
                {
                    return new UsageChange(UsageChangeStatus.NoMinutes);
                }

                db.UsageExtras.Add(UsageExtra.Create(personId, module, today, minutes, actorId, now, id));
                audit.Add(
                    actorId, AuditEvents.UsageExtraGiven, client,
                    string.Create(CultureInfo.InvariantCulture, $"{personId:N}|{module},minutes={minutes}"));
                await db.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
            }
        }

        Changed(personId);
        return await DescribeAsync(personId, cancellationToken);
    }

    /// <summary>Only after the commit: here it holds at once; in another instance, within the time of the cache.</summary>
    private void Changed(Guid personId)
    {
        grants.Invalidate(personId);
        gate.Recheck(personId);
    }

    private async Task<UsageChange> DescribeAsync(Guid personId, CancellationToken cancellationToken) =>
        new(UsageChangeStatus.Done, await reader.DescribeAsync(personId, time.GetUtcNow(), cancellationToken));

    private async Task<UsageChangeStatus?> RefusalAsync(Guid actorId, User? person, CancellationToken cancellationToken) =>
        StatusOf(await PeopleAuthority.CheckAsync(db, actorId, person, cancellationToken))
        ?? (person!.IsDisabled ? UsageChangeStatus.Revoked : null);

    private static UsageChangeStatus? StatusOf(PersonAccess access) => access switch
    {
        PersonAccess.Allowed => null,
        PersonAccess.Protected => UsageChangeStatus.Protected,
        _ => UsageChangeStatus.NotFound,
    };
}

internal static class UsageLimitsEndpoints
{
    public static void MapUsageLimits(this IEndpointRouteBuilder group)
    {
        group.MapGet("/guests/{id:guid}/usage", ReadAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .Produces<PersonTime>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound);

        group.MapPut("/guests/{id:guid}/limits", SetAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<IdentityDbContext>()
            .Produces<PersonTime>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);

        group.MapPost("/guests/{id:guid}/extra-minutes", GiveAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .RequireRateLimiting(RateLimitPolicies.Commands)
            .RequireIdempotency<IdentityDbContext>()
            .Produces<PersonTime>()
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }

    private static async Task<IResult> ReadAsync(Guid id, ICurrentUser current, UsageLimitsHandler handler, CancellationToken cancellationToken) =>
        current.UserId is not { } userId
            ? IdentityProblems.Unauthenticated()
            : Map(await handler.ReadAsync(userId, id, cancellationToken));

    private static async Task<IResult> SetAsync(
        Guid id, HttpContext http, ICurrentUser current, SetUsageLimitsRequest? request, UsageLimitsHandler handler,
        IOptions<IdentityModuleOptions> options, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        if (request?.TimeZone is { } zone && !UsageTimeOptions.IsKnownZone(zone))
        {
            return Invalid("timeZone", "Fuso horário inválido.");
        }

        var (limits, error) = UsageLimitRules.Parse(request?.Modules, options.Value.Usage.MaxHourRanges);
        return limits is null
            ? Invalid("modules", error!)
            : Map(await handler.SetAsync(userId, id, limits, request!.TimeZone, ClientInfo.From(http), cancellationToken));
    }

    private static async Task<IResult> GiveAsync(
        Guid id, HttpContext http, ICurrentUser current, GiveExtraMinutesRequest? request, UsageLimitsHandler handler,
        IOptions<IdentityModuleOptions> options, CancellationToken cancellationToken)
    {
        if (current.UserId is not { } userId)
        {
            return IdentityProblems.Unauthenticated();
        }

        if (!UsageRules.CanLimit(request?.Module))
        {
            return Invalid("module", "Só a TV e o PC têm limite de tempo.");
        }

        var max = options.Value.Usage.MaxExtraMinutes;
        return request!.Minutes is not { } minutes || minutes < 1 || minutes > max
            ? Invalid("minutes", string.Create(CultureInfo.InvariantCulture, $"Informe de 1 a {max} minutos."))
            : Map(await handler.GiveAsync(userId, id, request.Module!, minutes, IdempotencyKey.Of(http.Request), ClientInfo.From(http), cancellationToken));
    }

    private static ProblemHttpResult Invalid(string field, string message) =>
        ProblemDetailsExtensions.ValidationProblem(new Dictionary<string, string[]> { [field] = [message] });

    private static IResult Map(UsageChange change) => change.Status switch
    {
        UsageChangeStatus.Done => TypedResults.Ok(change.Time),
        UsageChangeStatus.Protected => IdentityProblems.PersonProtected(),
        UsageChangeStatus.Revoked => IdentityProblems.GuestRevoked(),
        UsageChangeStatus.NoMinutes => IdentityProblems.UsageNoMinutes(),
        _ => TypedResults.NotFound(),
    };
}
