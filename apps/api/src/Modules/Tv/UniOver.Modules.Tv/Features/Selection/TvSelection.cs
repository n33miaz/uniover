using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Persistence;

namespace UniOver.Modules.Tv.Features.Selection;

/// <summary>TV escolhida para a requisição. O id vazio é a "ainda sem TV salva": a rota responde 503 em vez de 404.</summary>
internal sealed record TvTarget(Guid Id, string AgentSlug, string Name, bool IsDefault)
{
    public bool IsPersisted => Id != Guid.Empty;

    /// <summary>A saved TV without a PC: nothing here reaches it, only the app does, from the network of the TV.</summary>
    public bool IsAppOnly => IsPersisted && string.IsNullOrEmpty(AgentSlug);
}

internal interface ITvCurrentSelection
{
    TvTarget Current { get; }

    bool TryGet(out TvTarget? target);

    void Set(TvTarget target);
}

internal sealed class TvCurrentSelection : ITvCurrentSelection
{
    private TvTarget? _target;

    public TvTarget Current => _target ?? throw new InvalidOperationException("A TV da requisição ainda não foi selecionada.");

    public bool TryGet(out TvTarget? target)
    {
        target = _target;
        return target is not null;
    }

    public void Set(TvTarget target) => _target = target ?? throw new ArgumentNullException(nameof(target));
}

/// <summary>
/// The only rule of visibility, so that a new route cannot reach the TV of another account by oversight: an account sees the TVs
/// it owns (the ones whose PC it paired, removed PCs included, and the ones it registered without a PC) and the ones it is a member of. No role adds anything, and
/// neither does the default TV. It refuses to answer while <see cref="ImplicitAccessGate"/> is closed.
/// </summary>
internal sealed class TvSelectionService(TvDbContext db, IAgentDirectory agents, ImplicitAccessGate gate)
{
    public async Task<IReadOnlyList<TvTarget>> ListVisibleAsync(Guid userId, CancellationToken cancellationToken) =>
        await (await VisibleToAsync(userId, cancellationToken))
            .OrderByDescending(t => t.IsDefault).ThenBy(t => t.Name).Select(ToTarget).ToListAsync(cancellationToken);

    /// <summary>
    /// The asked TV or, with none asked, the one the account opens on: its own choice, else the installation-wide default, else the
    /// first by name, always among the TVs it sees. Null (404) when it sees none, or not that one.
    /// </summary>
    public async Task<TvTarget?> ResolveAsync(Guid userId, Guid? requestedId, CancellationToken cancellationToken)
    {
        var visible = await VisibleToAsync(userId, cancellationToken);
        if (requestedId is { } id)
        {
            return await visible.Where(t => t.Id == id).Select(ToTarget).SingleOrDefaultAsync(cancellationToken);
        }

        var first = await visible
            .OrderByDescending(t => db.TvAccountDefaults.Any(d => d.UserId == userId && d.TvId == t.Id))
            .ThenByDescending(t => t.IsDefault).ThenBy(t => t.Name).ThenBy(t => t.Id)
            .Select(ToTarget).FirstOrDefaultAsync(cancellationToken);
        if (first is not null || await db.Tvs.AnyAsync(cancellationToken))
        {
            return first;
        }

        // Only an installation with no TV at all: the route stays reachable and answers 503. No PC is named here, because the
        // cached default could still name the PC of a TV another instance has just deleted.
        return new TvTarget(Guid.Empty, string.Empty, ConfiguredTv.DefaultName, true);
    }

    private async Task<IQueryable<ConfiguredTv>> VisibleToAsync(Guid userId, CancellationToken cancellationToken)
    {
        gate.EnsureOpen();
        var ownSlugs = await agents.ListSlugsPairedByAsync(userId, cancellationToken);
        return db.Tvs.AsNoTracking()
            .Where(t => ownSlugs.Contains(t.AgentSlug!) || (t.AgentSlug == null && t.OwnerId == userId)
                || db.TvMembers.Any(m => m.TvId == t.Id && m.UserId == userId));
    }

    private static readonly System.Linq.Expressions.Expression<Func<ConfiguredTv, TvTarget>> ToTarget =
        tv => new TvTarget(tv.Id, tv.AgentSlug ?? string.Empty, tv.Name, tv.IsDefault);
}

/// <summary>Marks a route that changes only what the server keeps, and so also serves a TV without a PC.</summary>
[AttributeUsage(AttributeTargets.Method)]
internal sealed class ServesTvWithoutPcAttribute : Attribute;

internal static class TvSelectionEndpointFilter
{
    public static RouteHandlerBuilder ServeTvWithoutPc(this RouteHandlerBuilder route) => route.WithMetadata(new ServesTvWithoutPcAttribute());

    public static async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var path = context.HttpContext.Request.Path.Value;
        // Before any exception below: those routes also answer by what the account sees.
        if (path?.EndsWith("/info", StringComparison.Ordinal) != true
            && !context.HttpContext.RequestServices.GetRequiredService<ImplicitAccessGate>().IsOpen)
        {
            return TvProblems.AccessNotReady();
        }

        // A lista de permissões pendentes é da conta (todas as TVs dela de uma vez) e não de uma TV escolhida; o pedido
        // (<c>/permission/request</c>) passa pelo filtro e só alcança uma TV que a conta vê.
        if (path is not null && (path.EndsWith("/info", StringComparison.Ordinal)
            || path.StartsWith("/api/v1/tv/config", StringComparison.Ordinal)
            || path.StartsWith("/api/v1/tv/tvs", StringComparison.Ordinal)
            || string.Equals(path.TrimEnd('/'), "/api/v1/tv/permission", StringComparison.Ordinal)
            // Who accepts a link may not see any TV yet.
            || path.StartsWith("/api/v1/tv/share-links", StringComparison.Ordinal)
            || path.StartsWith("/api/v1/tv/siri", StringComparison.Ordinal)))
        {
            return await next(context);
        }

        var current = context.HttpContext.RequestServices.GetRequiredService<ITvCurrentSelection>();
        var user = context.HttpContext.RequestServices.GetRequiredService<ICurrentUser>();
        if (user.UserId is not { } userId)
        {
            return TvProblems.Unauthenticated();
        }

        Guid? requestedId = null;
        if (context.HttpContext.Request.Query.TryGetValue("tvId", out var raw))
        {
            if (raw.Count != 1 || !Guid.TryParse(raw[0], out var parsed))
            {
                return Results.NotFound();
            }

            requestedId = parsed;
        }

        var selected = await context.HttpContext.RequestServices.GetRequiredService<TvSelectionService>()
            .ResolveAsync(userId, requestedId, context.HttpContext.RequestAborted);
        if (selected is null)
        {
            return Results.NotFound();
        }

        // Decided once, for every route: reading is free, and what changes something goes to the PC unless the route says otherwise.
        if (selected.IsAppOnly && !HttpMethods.IsGet(context.HttpContext.Request.Method)
            && context.HttpContext.GetEndpoint()?.Metadata.GetMetadata<ServesTvWithoutPcAttribute>() is null)
        {
            return TvProblems.AppOnly();
        }

        current.Set(selected);
        return await next(context);
    }
}
