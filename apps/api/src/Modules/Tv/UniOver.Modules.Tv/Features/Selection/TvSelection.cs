using System.Linq.Expressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Query;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Features.Config;
using UniOver.Modules.Tv.Features.Nearby;
using UniOver.Modules.Tv.Features.PhoneAccess;
using UniOver.Modules.Tv.Features.Tvs;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Selection;

/// <summary>TV escolhida para a requisição. O id vazio é a "ainda sem TV salva": a rota responde 503 em vez de 404.</summary>
/// <param name="OwnerId">The account that owns the TV, when it is the one asking or the one that shares it by the family; null: not known here.</param>
internal sealed record TvTarget(
    Guid Id, string AgentSlug, string Name, bool IsDefault, ReceivedTv? Received = null, bool IsAway = false, Guid? OwnerId = null)
{
    /// <summary>The account sees the TV only because a family shares it: it uses the TV and changes nothing of the holder.</summary>
    public bool IsOnlyReceived => Received is { IsOnly: true };

    public bool IsPersisted => Id != Guid.Empty;

    /// <summary>A saved TV without a PC: nothing here reaches it, only the app does, from the network of the TV.</summary>
    public bool IsAppOnly => IsPersisted && string.IsNullOrEmpty(AgentSlug);

    /// <summary>What a command to a TV without a PC gives. With <see cref="IsAway"/> it has one, which is on another TV now.</summary>
    public TvSendOutcome WithoutPc => TvSendOutcome.Failed(TvSendStatus.AppOnly, IsAway ? TvProblems.AwayCode : null);
}

/// <summary>What the family of the holder lets the account do with one TV (ADR 0058).</summary>
/// <param name="Scopes">What may be done with it (<see cref="ShareScopes"/>).</param>
/// <param name="Until">The first instant without the access; null = no end.</param>
/// <param name="IsOnly">The account neither owns the TV nor is a member of it.</param>
internal sealed record ReceivedTv(Guid HolderId, IReadOnlyList<string> Scopes, DateTimeOffset? Until, bool IsOnly);

/// <summary>
/// A TV as the list of the account shows it: whether the account owns it, whether it is the one it opens on, and the records without a
/// PC that became it.
/// </summary>
internal sealed record ListedTv(ConfiguredTv Tv, bool IsOwner, bool IsAccountDefault, ReceivedTv? Received, IReadOnlyList<Guid> Joined);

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
/// it owns (the ones whose PC it paired, removed PCs included, and the ones it registered without a PC), the ones it is a member of and the
/// ones a family shares with it, while they still belong to who shares them. No role adds anything, and
/// neither does the default TV. It refuses to answer while <see cref="ImplicitAccessGate"/> is closed.
/// <para>
/// What is received brings its permission to the whole account, so <see cref="CheckAsync"/> says what the account may do with one TV:
/// what was received serves only the TV received, and any other needs the permission stored in the account.
/// </para>
/// </summary>
internal sealed class TvSelectionService(
    TvDbContext db, IAgentDirectory agents, ImplicitAccessGate gate, IFamilyAccess family, IAccessGrants grants, IOptions<TvModuleOptions> options,
    PhoneAccessWorker phoneAccess, TimeProvider time)
{
    private static readonly Dictionary<string, string> ScopeOf = new(StringComparer.Ordinal)
    {
        [AccessPermissions.TvControl] = ShareScopes.Control,
        [AccessPermissions.TvPower] = ShareScopes.Power,
        [AccessPermissions.TvLaunch] = ShareScopes.Launch,
    };

    /// <summary>What decides which TVs an account sees, read once for each question.</summary>
    /// <param name="Uses">The account has the module stored: without it only what is received is seen.</param>
    private sealed record Reach(
        Guid UserId, bool Uses, IReadOnlyList<ReceivedAccess> Received, IReadOnlyDictionary<Guid, IReadOnlyList<string>> Slugs)
    {
        public IReadOnlyList<string> SlugsOf(Guid userId) => Slugs.GetValueOrDefault(userId) ?? [];

        public bool Owns(Guid userId, string? slug, Guid? ownerId) => slug is null ? ownerId == userId : SlugsOf(userId).Contains(slug, StringComparer.Ordinal);

        /// <param name="joined">The records that became this TV: what was shared with their ids is now shared with this one.</param>
        public ReceivedTv? Receives(Guid tvId, string? slug, Guid? ownerId, bool isMember, IReadOnlyList<Guid> joined)
        {
            // A TV has one holder, and a person has one end in the family of each holder.
            var shares = Received.Where(r => (r.ItemId is not { } item || item == tvId || joined.Contains(item)) && Owns(r.HolderId, slug, ownerId)).ToList();
            return shares.Count == 0
                ? null
                : new ReceivedTv(
                    shares[0].HolderId, [.. shares.SelectMany(s => s.Scopes).Distinct(StringComparer.Ordinal)], shares[0].Until,
                    IsOnly: !Uses || !(isMember || Owns(UserId, slug, ownerId)));
        }
    }

    private sealed record Row(Guid Id, string? AgentSlug, Guid? OwnerId, string Name, bool IsDefault, bool IsMember, List<Guid> Joined, bool IsAway);

    public async Task<IReadOnlyList<TvTarget>> ListVisibleAsync(Guid userId, CancellationToken cancellationToken)
    {
        var reach = await ReachAsync(userId, cancellationToken);
        var rows = await Rows(VisibleTo(reach).OrderByDescending(t => t.IsDefault).ThenBy(t => t.Name), userId).ToListAsync(cancellationToken);
        return [.. rows.Select(r => ToTarget(r, reach))];
    }

    /// <summary>
    /// Whether the account may do what <paramref name="permission"/> says with this TV, and until when. Costs no query: the answers come
    /// from the memory of the permissions, against the clock of the server.
    /// </summary>
    public async Task<(bool IsAllowed, DateTimeOffset? Until)> CheckAsync(
        Guid userId, TvTarget tv, string permission, CancellationToken cancellationToken)
    {
        if (!tv.IsOnlyReceived && (!options.Value.Family || await grants.HasOwnAsync(userId, permission, cancellationToken)))
        {
            return (true, null);
        }

        return tv.Received is { } received && ScopeOf.TryGetValue(permission, out var scope) && received.Scopes.Contains(scope, StringComparer.Ordinal)
            ? (true, received.Until)
            : (false, null);
    }

    /// <summary>Connecting a TV, accepting a link and all that is not using a TV need the module stored in the account.</summary>
    public async Task<bool> HasOwnModuleAsync(Guid userId, CancellationToken cancellationToken) =>
        !options.Value.Family || await grants.HasOwnAsync(userId, AccessPermissions.TvModule, cancellationToken);

    /// <summary>
    /// The whole rows of the TVs the account sees, in the order of <see cref="ListVisibleAsync"/>. The one it opens on is the
    /// one <see cref="ResolveAsync"/> gives with none asked: its choice or, without one, the first of this order.
    /// </summary>
    /// <param name="toOldApp">The app does not follow a joined record, so the ones of the account are in its list, as before the join.</param>
    public async Task<IReadOnlyList<ListedTv>> ListAsync(Guid userId, CancellationToken cancellationToken, bool toOldApp = false)
    {
        var reach = await ReachAsync(userId, cancellationToken);
        var rows = await VisibleTo(reach, toOldApp ? t => t.OwnerId == userId : null)
            .OrderByDescending(t => t.IsDefault).ThenBy(t => t.Name).ThenBy(t => t.Id)
            .Select(t => new
            {
                Tv = t,
                Chosen = db.TvAccountDefaults.Any(d => d.UserId == userId && d.TvId == t.Id),
                ChosenBefore = db.TvAccountDefaults.Any(d => d.UserId == userId && db.TvJoins.Any(j => j.IntoId == t.Id && j.FromId == d.TvId)),
                IsMember = db.TvMembers.Any(m => m.TvId == t.Id && m.UserId == userId),
                Joined = db.TvJoins.Where(j => j.IntoId == t.Id).Select(j => j.FromId).ToList(),
            })
            .ToListAsync(cancellationToken);
        rows.ForEach(r => phoneAccess.Seen(r.Tv.Id, r.Tv.AgentSlug));
        var opensOn = (rows.Find(r => r.Chosen) ?? rows.Find(r => r.ChosenBefore) ?? rows.FirstOrDefault())?.Tv.Id;
        return [.. rows.Select(r => new ListedTv(
            r.Tv,
            reach.Owns(userId, r.Tv.AgentSlug, r.Tv.OwnerId),
            r.Tv.Id == opensOn,
            reach.Receives(r.Tv.Id, r.Tv.AgentSlug, r.Tv.OwnerId, r.IsMember, r.Joined),
            r.Joined))];
    }

    /// <summary>
    /// The asked TV or, with none asked, the one the account opens on: its own choice, else the installation-wide default, else the
    /// first by name, always among the TVs it sees. Null (404) when it sees none, or not that one.
    /// </summary>
    public async Task<TvTarget?> ResolveAsync(Guid userId, Guid? requestedId, CancellationToken cancellationToken)
    {
        var reach = await ReachAsync(userId, cancellationToken);
        if (requestedId is { } id)
        {
            // A record that was joined still answers to its owner while an old app may be using it.
            var since = time.GetUtcNow() - options.Value.ForgettingAppWait;
            return await Rows(VisibleTo(reach, t => t.OwnerId == userId && t.ForgettingAppAt >= since).Where(t => t.Id == id), userId).SingleOrDefaultAsync(cancellationToken) is { } asked
                ? ToTarget(asked, reach)
                : null;
        }

        var first = await Rows(
            VisibleTo(reach)
                .OrderByDescending(t => db.TvAccountDefaults.Any(
                    d => d.UserId == userId && (d.TvId == t.Id || db.TvJoins.Any(j => j.IntoId == t.Id && j.FromId == d.TvId))))
                .ThenByDescending(t => t.IsDefault).ThenBy(t => t.Name).ThenBy(t => t.Id),
            userId).FirstOrDefaultAsync(cancellationToken);
        if (first is not null || await db.Tvs.AnyAsync(cancellationToken))
        {
            return first is null ? null : ToTarget(first, reach);
        }

        // Only an installation with no TV at all: the route stays reachable and answers 503. No PC is named here, because the
        // cached default could still name the PC of a TV another instance has just deleted.
        return new TvTarget(Guid.Empty, string.Empty, ConfiguredTv.DefaultName, true);
    }

    /// <summary>The TV that the record <paramref name="id"/> became, only when the account sees that TV; null for any other id.</summary>
    public async Task<Guid?> JoinedIntoAsync(Guid userId, Guid id, CancellationToken cancellationToken) =>
        await db.TvJoins.AsNoTracking().Where(j => j.FromId == id).Select(j => (Guid?)j.IntoId).SingleOrDefaultAsync(cancellationToken) is { } into
            ? (await ResolveAsync(userId, into, cancellationToken))?.Id
            : null;

    /// <summary>
    /// False for a record that was joined, except for what an old app of the owner does with the TV it had: read, rename and delete it.
    /// A person or a PC is given to the TV that stayed.
    /// </summary>
    public async Task<bool> IsManagedAsync(Guid userId, Guid id, string method, CancellationToken cancellationToken) =>
        !await db.IsJoinedAsync(id, cancellationToken)
        || ((HttpMethods.IsGet(method) || HttpMethods.IsPatch(method) || HttpMethods.IsDelete(method))
            && await ResolveAsync(userId, id, cancellationToken) is not null);

    /// <summary>The TVs the account sees, for a read that filters or projects them in the same command.</summary>
    public async Task<IQueryable<ConfiguredTv>> VisibleToAsync(Guid userId, CancellationToken cancellationToken) =>
        VisibleTo(await ReachAsync(userId, cancellationToken));

    private async Task<Reach> ReachAsync(Guid userId, CancellationToken cancellationToken)
    {
        gate.EnsureOpen();
        var received = options.Value.Family ? await family.ReceivedAsync(userId, AccessPermissions.TvModule, cancellationToken) : [];
        // One query, whatever the number of holders.
        var slugs = await agents.ListSlugsPairedByAsync([userId, .. received.Select(r => r.HolderId).Distinct()], cancellationToken);
        return new Reach(userId, received.Count == 0 || await HasOwnModuleAsync(userId, cancellationToken), received, slugs);
    }

    /// <param name="reach">What the account sees.</param>
    /// <param name="kept">Which of the records that were joined are also in the answer; null: none.</param>
    private IQueryable<ConfiguredTv> VisibleTo(Reach reach, Expression<Func<ConfiguredTv, bool>>? kept = null)
    {
        var userId = reach.UserId;
        Expression<Func<ConfiguredTv, bool>> visible = t => false;
        if (reach.Uses)
        {
            visible = Or(TvOwnership.OwnedBy(userId, reach.SlugsOf(userId)), t => db.TvMembers.Any(m => m.TvId == t.Id && m.UserId == userId));
        }

        foreach (var holder in reach.Received.GroupBy(r => r.HolderId))
        {
            var ofHolder = db.Tvs.Where(TvOwnership.OwnedBy(holder.Key, reach.SlugsOf(holder.Key)));
            if (holder.All(r => r.ItemId is not null))
            {
                Guid[] items = [.. holder.Select(r => r.ItemId!.Value)];
                ofHolder = ofHolder.Where(t => items.Contains(t.Id) || db.TvJoins.Any(j => j.IntoId == t.Id && items.Contains(j.FromId)));
            }

            visible = Or(visible, t => ofHolder.Any(h => h.Id == t.Id));
        }

        Expression<Func<ConfiguredTv, bool>> shown = t => !db.TvJoins.Any(j => j.FromId == t.Id);
        return db.Tvs.AsNoTracking().Where(visible).Where(kept is null ? shown : Or(shown, kept));
    }

    private static Expression<Func<ConfiguredTv, bool>> Or(Expression<Func<ConfiguredTv, bool>> one, Expression<Func<ConfiguredTv, bool>> other) =>
        one.Update(
            Expression.OrElse(one.Body, ReplacingExpressionVisitor.Replace(other.Parameters[0], one.Parameters[0], other.Body)), one.Parameters);

    private IQueryable<Row> Rows(IQueryable<ConfiguredTv> tvs, Guid userId) =>
        tvs.Select(t => new Row(
            t.Id, t.AgentSlug, t.OwnerId, t.Name, t.IsDefault, db.TvMembers.Any(m => m.TvId == t.Id && m.UserId == userId),
            db.TvJoins.Where(j => j.IntoId == t.Id).Select(j => j.FromId).ToList(), t.ParkedOn != null));

    private TvTarget ToTarget(Row tv, Reach reach)
    {
        phoneAccess.Seen(tv.Id, tv.AgentSlug);
        var received = reach.Receives(tv.Id, tv.AgentSlug, tv.OwnerId, tv.IsMember, tv.Joined);
        var owner = reach.Owns(reach.UserId, tv.AgentSlug, tv.OwnerId) ? reach.UserId : received?.HolderId;
        return new(tv.Id, tv.AgentSlug ?? string.Empty, tv.Name, tv.IsDefault, received, tv.IsAway, owner);
    }
}

/// <summary>Marks a route that changes only what the server keeps, and so also serves a TV without a PC.</summary>
[AttributeUsage(AttributeTargets.Method)]
internal sealed class ServesTvWithoutPcAttribute : Attribute;

/// <summary>
/// Marks a route that chooses no TV before it runs and also serves an account that only receives TVs from a family. Without the mark such
/// a route needs the module stored in the account.
/// </summary>
[AttributeUsage(AttributeTargets.Method)]
internal sealed class ServesWhoOnlyReceivesAttribute : Attribute;

internal static class TvSelectionEndpointFilter
{
    public static RouteHandlerBuilder ServeTvWithoutPc(this RouteHandlerBuilder route) => route.WithMetadata(new ServesTvWithoutPcAttribute());

    public static RouteHandlerBuilder ServeWhoOnlyReceives(this RouteHandlerBuilder route) => route.WithMetadata(new ServesWhoOnlyReceivesAttribute());

    public static async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var path = context.HttpContext.Request.Path.Value;
        var endpoint = context.HttpContext.GetEndpoint();
        var user = context.HttpContext.RequestServices.GetRequiredService<ICurrentUser>();
        var selections = context.HttpContext.RequestServices.GetRequiredService<TvSelectionService>();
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
            // The role of the administrator has every permission stored; /info asks for no account.
            return user.UserId is not { } account
                || endpoint?.Metadata.GetMetadata<ServesWhoOnlyReceivesAttribute>() is not null
                || TvLinkedAgents.IsAdministrator(context.HttpContext.User)
                || await selections.HasOwnModuleAsync(account, context.HttpContext.RequestAborted)
                    ? await next(context)
                    : Results.Forbid();
        }

        var current = context.HttpContext.RequestServices.GetRequiredService<ITvCurrentSelection>();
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

        var selected = await selections.ResolveAsync(userId, requestedId, context.HttpContext.RequestAborted);
        if (selected is null)
        {
            return TvProblems.NotFound(requestedId is { } gone
                ? await selections.JoinedIntoAsync(userId, gone, context.HttpContext.RequestAborted)
                : null);
        }

        if (await RefusalAsync(context.HttpContext, endpoint, selections, userId, selected) is { } refusal)
        {
            return refusal;
        }

        if (selected.IsAppOnly && selected.IsAway && endpoint?.Metadata.GetMetadata<ConnectsChosenTvAttribute>() is not null)
        {
            await context.HttpContext.RequestServices.GetRequiredService<NearbyTvReplacement>()
                .TakeAsync(userId, selected.Id, context.HttpContext.RequestAborted);
            // Read again whatever happened: another request of the same person may have done it.
            if (await selections.ResolveAsync(userId, selected.Id, context.HttpContext.RequestAborted) is not { } replaced)
            {
                return TvProblems.NotFound(null);
            }

            selected = replaced;
        }

        // Decided once, for every route: reading is free, and what changes something goes to the PC unless the route says otherwise.
        if (selected.IsAppOnly && !HttpMethods.IsGet(context.HttpContext.Request.Method)
            && endpoint?.Metadata.GetMetadata<ServesTvWithoutPcAttribute>() is null)
        {
            return TvProblems.Fail(selected.WithoutPc);
        }

        current.Set(selected);
        return await next(context);
    }

    /// <summary>
    /// The authorization of the route asked whether the account has the permission for some TV; here it is asked for the chosen one. The
    /// permissions are read from the policies of the route, so a route added later is covered. To what is not using it, a TV only received
    /// answers as one that does not exist.
    /// </summary>
    private static async Task<IResult?> RefusalAsync(
        HttpContext http, Endpoint? endpoint, TvSelectionService selections, Guid userId, TvTarget tv)
    {
        // The role of the administrator has every permission stored, so only what is received is left to ask.
        if (!tv.IsPersisted || (!tv.IsOnlyReceived && TvLinkedAgents.IsAdministrator(http.User)))
        {
            return null;
        }

        foreach (var policy in endpoint?.Metadata.GetOrderedMetadata<IAuthorizeData>().Select(a => a.Policy) ?? [])
        {
            if (PermissionsOf(policy) is not { } permissions)
            {
                // The module only lets who receives the TV read it; every other policy is about managing one.
                if (tv.IsOnlyReceived && !(IsOfModule(policy) && HttpMethods.IsGet(http.Request.Method)))
                {
                    return Results.NotFound();
                }

                continue;
            }

            var allowed = false;
            foreach (var permission in permissions)
            {
                allowed = allowed || (await selections.CheckAsync(userId, tv, permission, http.RequestAborted)).IsAllowed;
            }

            if (!allowed)
            {
                return Results.Forbid();
            }
        }

        return null;
    }

    private static bool IsOfModule(string? policy) => policy == TvAuth.Module || policy == TvAuth.StreamPolicy;

    /// <summary>The permissions of which any one opens the route; null when the policy is not about what is done with a TV.</summary>
    private static string[]? PermissionsOf(string? policy) =>
        policy == TvAuth.PermissionLease ? [AccessPermissions.TvControl, AccessPermissions.TvLaunch]
        : !IsOfModule(policy) && policy?.StartsWith(AccessPermissions.PolicyPrefix, StringComparison.Ordinal) == true
            ? [policy[AccessPermissions.PolicyPrefix.Length..]]
            : null;
}
