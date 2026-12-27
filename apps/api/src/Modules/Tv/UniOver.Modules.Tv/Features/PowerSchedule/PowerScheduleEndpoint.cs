using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.SharedKernel;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Selection;
using UniOver.Modules.Tv.Persistence;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.Modules.Tv.Features.PowerSchedule;

internal sealed record SavePowerScheduleRequest(DateTimeOffset DueAtUtc, string? TimeZone, long? Version);
internal sealed record PowerScheduleView(Guid Id, DateTimeOffset DueAtUtc, string TimeZone, string Status, string? Result, string? Reason, long Version);
internal sealed record PowerScheduleResponse(PowerScheduleView? Active, PowerScheduleView? Last);

internal sealed class PowerScheduleHandler(TvDbContext db, ITvCurrentSelection selection, TimeProvider time, PowerScheduleSignal signal)
{
    private const string RequestedReason = "requested";

    public async Task<PowerScheduleResponse> ReadAsync(CancellationToken ct)
    {
        var tvId = selection.Current.Id;
        var active = await db.PowerSchedules.AsNoTracking().Where(x => x.TvId == tvId
            && (x.Status == Schedule.Pending || x.Status == Schedule.Dispatching)).FirstOrDefaultAsync(ct);
        var last = await db.PowerSchedules.AsNoTracking().Where(x => x.TvId == tvId
            && (x.Status == Schedule.Completed || x.Status == Schedule.Cancelled))
            .OrderByDescending(x => x.UpdatedAt).FirstOrDefaultAsync(ct);
        return new PowerScheduleResponse(
            active is null ? null : View(active), last is null ? null : View(last));
    }

    public async Task<(PowerScheduleView? View, string? Error)> SaveAsync(SavePowerScheduleRequest request, Guid userId, bool isOwner, ClientInfo client, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        if (request.TimeZone is null || request.TimeZone.Length > 100
            || (request.TimeZone != "UTC" && !request.TimeZone.Contains('/'))
            || !TimeZoneInfo.TryFindSystemTimeZoneById(request.TimeZone, out _)
            || request.DueAtUtc.Offset != TimeSpan.Zero || request.DueAtUtc <= now || request.DueAtUtc > now.AddDays(7))
        {
            return (null, "invalid");
        }

        var target = selection.Current;
        if (!target.IsPersisted || string.IsNullOrWhiteSpace(target.AgentSlug)) return (null, "unconfigured");

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        // Bloqueia a linha da TV para serializar criação e edição e para conferir seu vínculo atual.
        var tv = await db.Tvs.FromSqlInterpolated($"SELECT * FROM tv.tvs WHERE id = {target.Id} FOR UPDATE").SingleOrDefaultAsync(ct);
        if (tv is null || tv.AgentSlug != target.AgentSlug) return (null, "changed");
        var active = await db.PowerSchedules.SingleOrDefaultAsync(x => x.TvId == tv.Id
            && (x.Status == Schedule.Pending || x.Status == Schedule.Dispatching), ct);
        var action = active is null ? "create" : "change";
        if (active is null)
        {
            if (request.Version is not null) return (null, "changed");
            active = Schedule.Create(tv.Id, tv.AgentSlug, userId, isOwner, request.DueAtUtc, request.TimeZone, now);
            db.PowerSchedules.Add(active);
        }
        else
        {
            if (active.IsRepeatOf(request.Version, request.DueAtUtc, request.TimeZone, userId)) return (View(active), null);
            if (active.Status != Schedule.Pending || request.Version != active.Version) return (null, "changed");
            active.Change(request.DueAtUtc, request.TimeZone, userId, isOwner, now);
        }

        db.CommandAudit.Add(CommandAuditEntry.Create(userId, tv.AgentSlug, TvCommandNames.PowerSchedule,
            action, true, null, null, client, now, tv.Id));
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            return (null, "changed");
        }
        await transaction.CommitAsync(ct);
        // Só depois do commit: avisar antes faria o laço olhar uma linha ainda invisível e voltar a dormir.
        signal.Notify();
        return (View(active), null);
    }

    public async Task<bool> CancelAsync(long version, Guid userId, ClientInfo client, CancellationToken ct)
    {
        var tvId = selection.Current.Id;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var active = await db.PowerSchedules.FromSqlInterpolated($"SELECT * FROM tv.power_schedules WHERE tv_id = {tvId} AND status = 'pending' FOR UPDATE")
            .SingleOrDefaultAsync(ct);
        if (active is null) return await WasCancelledAsync(tvId, version, ct);
        if (active.Version != version) return false;
        active.Cancel(RequestedReason, time.GetUtcNow());
        db.CommandAudit.Add(CommandAuditEntry.Create(userId, active.AgentSlug, TvCommandNames.PowerSchedule,
            "cancel", true, null, null, client, time.GetUtcNow(), tvId));
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        signal.Notify();
        return true;
    }

    /// <summary>O mesmo cancelamento repetido (a resposta se perdeu): o último agendamento da TV já foi cancelado a partir desta versão.</summary>
    private async Task<bool> WasCancelledAsync(Guid tvId, long version, CancellationToken ct)
    {
        var last = await db.PowerSchedules.AsNoTracking().Where(x => x.TvId == tvId)
            .OrderByDescending(x => x.CreatedAt).FirstOrDefaultAsync(ct);
        return last is { Status: Schedule.Cancelled, Reason: RequestedReason } && last.Version == version + 1;
    }

    private static PowerScheduleView View(Schedule x) =>
        new(x.Id, x.DueAtUtc, x.TimeZone, x.Status, x.Result, x.Reason, x.Version);
}

internal static class PowerScheduleEndpoint
{
    /// <summary>O `type` do 409: a versão enviada não é mais a do agendamento, ou o desligamento já está sendo enviado.</summary>
    public const string ChangedType = "power-schedule-changed";

    public static void MapPowerSchedule(this IEndpointRouteBuilder group)
    {
        group.MapGet("/power/schedule", ReadAsync).RequireAuthorization(TvAuth.Power).Produces<PowerScheduleResponse>();
        group.MapPut("/power/schedule", SaveAsync).RequireAuthorization(TvAuth.Power)
            .RequireRateLimiting(RateLimitPolicies.Commands).Produces<PowerScheduleView>();
        group.MapDelete("/power/schedule", CancelAsync).RequireAuthorization(TvAuth.Power)
            .RequireRateLimiting(RateLimitPolicies.Commands).Produces(StatusCodes.Status204NoContent);
    }

    private static async Task<IResult> ReadAsync(ITvCurrentSelection selection, PowerScheduleHandler handler, CancellationToken ct) =>
        selection.Current.IsPersisted ? TypedResults.Ok(await handler.ReadAsync(ct)) : TypedResults.Ok(new PowerScheduleResponse(null, null));

    private static async Task<IResult> SaveAsync(SavePowerScheduleRequest? request, ICurrentUser current, System.Security.Claims.ClaimsPrincipal principal, HttpContext http, PowerScheduleHandler handler, CancellationToken ct)
    {
        if (current.UserId is not { } userId) return Results.Unauthorized();
        if (request is null) return InvalidRequest();
        var (view, error) = await handler.SaveAsync(request, userId, AccountRoles.Of(principal) == AccountRoles.Owner, TvHttp.ClientOf(http), ct);
        return error switch
        {
            "invalid" => InvalidRequest(),
            "unconfigured" => Results.Problem(statusCode: 503, title: "Configure a TV antes de agendar."),
            "changed" => Changed(),
            _ => TypedResults.Ok(view),
        };
    }

    private static async Task<IResult> CancelAsync(long version, ICurrentUser current, HttpContext http, PowerScheduleHandler handler, CancellationToken ct)
    {
        if (current.UserId is not { } userId) return TypedResults.Unauthorized();
        return await handler.CancelAsync(version, userId, TvHttp.ClientOf(http), ct)
            ? TypedResults.NoContent()
            : Changed();
    }

    private static IResult Changed() => Results.Problem(statusCode: 409, title: "O agendamento mudou. Atualize a tela.",
        type: ProblemDetailsExtensions.TypeBase + ChangedType);

    private static Microsoft.AspNetCore.Http.HttpResults.ProblemHttpResult InvalidRequest() => ProblemDetailsExtensions.ValidationProblem(
        new Dictionary<string, string[]> { ["schedule"] = ["Informe um horário UTC futuro (até sete dias) e um fuso IANA válido."] });
}
