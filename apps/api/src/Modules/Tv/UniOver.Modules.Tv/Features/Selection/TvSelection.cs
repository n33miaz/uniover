using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Devices.Contracts.Agents;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Persistence;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Features.Selection;

/// <summary>TV escolhida para a requisição. O id vazio é a "ainda sem TV salva": a rota responde 503 em vez de 404.</summary>
internal sealed record TvTarget(Guid Id, string AgentSlug, string Name, bool IsDefault)
{
    public bool IsPersisted => Id != Guid.Empty;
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

/// <summary>O que uma conta que não é administradora enxerga.</summary>
internal enum MemberScope
{
    Memberships,
    DefaultTv,
    Nothing,
}

/// <summary>
/// Centraliza a regra de visibilidade para que uma rota nova não consiga, por esquecimento, operar uma TV de outra conta.
/// Quem tem filiação vê as TVs das quais é membro. Quem já teve e foi retirado (marca <see cref="TvMemberOptOut"/>) não vê TV
/// nenhuma: perder a última TV não pode entregar a TV do dono. Quem NUNCA teve filiação só segue a TV padrão se a conta é de
/// antes dos convites por módulo (marca do Identity, gravada uma única vez pela migration) ou se ganhou o módulo da TV depois
/// disso (a concessão vigente de <c>module:tv</c>, lida no Identity a cada pedido: nenhuma cópia dela é lida aqui, então
/// retirar o módulo tira a TV na hora). Sem nenhuma das duas, nada. O administrador vê todas.
/// Besides all that, an account always sees the TVs it owns: the ones whose PC it paired, removed PCs included.
/// </summary>
internal sealed class TvSelectionService(
    TvDbContext db, ITvAgentResolver defaultAgent, IAccountRoleDirectory accounts, IAgentDirectory agents)
{
    /// <summary>
    /// A regra pura. Filiação primeiro (vence a marca de retirada, que pode sobrar de antes de a conta voltar a uma TV),
    /// depois a retirada, e só então quem segue a TV padrão (conta antiga ou que ganhou o módulo da TV). Na falta de tudo,
    /// nada: a TV do dono nunca é o padrão de uma conta nova.
    /// </summary>
    internal static MemberScope Decide(bool hasMembership, bool hasOptOut, bool followsDefault) =>
        hasMembership ? MemberScope.Memberships
        : hasOptOut ? MemberScope.Nothing
        : followsDefault ? MemberScope.DefaultTv
        : MemberScope.Nothing;

    public async Task<IReadOnlyList<TvTarget>> ListVisibleAsync(Guid userId, bool isOwner, CancellationToken cancellationToken)
    {
        IQueryable<ConfiguredTv> visible;
        if (isOwner)
        {
            visible = db.Tvs.AsNoTracking();
        }
        else
        {
            visible = VisibleFor(
                await ScopeOfMemberAsync(userId, cancellationToken), userId, await agents.ListSlugsPairedByAsync(userId, cancellationToken));
        }

        return await visible.OrderByDescending(t => t.IsDefault).ThenBy(t => t.Name).Select(ToTarget).ToListAsync(cancellationToken);
    }

    public async Task<TvTarget?> ResolveAsync(Guid userId, bool isOwner, Guid? requestedId, CancellationToken cancellationToken)
    {
        IQueryable<ConfiguredTv> visible;
        var seesNothingByRule = false;
        if (isOwner)
        {
            visible = db.Tvs.AsNoTracking();
        }
        else
        {
            var scope = await ScopeOfMemberAsync(userId, cancellationToken);
            seesNothingByRule = scope == MemberScope.Nothing;
            visible = VisibleFor(scope, userId, await agents.ListSlugsPairedByAsync(userId, cancellationToken));
        }

        if (await visible.AnyAsync(cancellationToken))
        {
            var query = visible;
            if (requestedId is { } id)
            {
                return await query.Where(t => t.Id == id).Select(ToTarget).SingleOrDefaultAsync(cancellationToken);
            }

            return await query.OrderByDescending(t => t.IsDefault).ThenBy(t => t.Name).Select(ToTarget).FirstOrDefaultAsync(cancellationToken);
        }

        // Sem linha salva ainda não há TV. Nunca aceita tvId nesse modo: não
        // há uma TV cuja visibilidade possa ser comprovada.
        // Retirada da última TV: nem o "ainda sem TV" abaixo vale, a resposta dele também é sobre a TV do dono.
        if (requestedId is not null || seesNothingByRule)
        {
            return null;
        }

        var binding = await defaultAgent.ResolveAsync(cancellationToken);
        // A rota continua alcançável sem agente configurado para responder 503, como no contrato antigo; 404 é reservado
        // para um tvId que a conta não consegue ver.
        return new TvTarget(Guid.Empty, binding.AgentSlug ?? string.Empty, binding.Name, true);
    }

    public Task<ConfiguredTv?> FindByAgentAsync(string agentSlug, CancellationToken cancellationToken) =>
        db.Tvs.SingleOrDefaultAsync(t => t.AgentSlug == agentSlug, cancellationToken);

    /// <summary>
    /// Ver <see cref="Decide"/>. Filiação e retirada vão numa só consulta para virem do mesmo instante: separadas, uma conta
    /// que entra ou sai de uma TV bem no meio poderia aparecer, por um instante, como "nunca teve filiação". A conta antiga e
    /// a concessão do módulo da TV (ambas do Identity) só são lidas quando falta o resto, numa leitura à parte.
    /// </summary>
    private async Task<MemberScope> ScopeOfMemberAsync(Guid userId, CancellationToken cancellationToken)
    {
        var evidence = await db.TvMembers.AsNoTracking().Where(m => m.UserId == userId).Select(m => 1)
            .Concat(db.TvMemberOptOuts.AsNoTracking().Where(o => o.UserId == userId).Select(o => 2))
            .Distinct()
            .ToListAsync(cancellationToken);
        var hasMembership = evidence.Contains(1);
        var hasOptOut = evidence.Contains(2);
        // Vale a concessão VIGENTE do módulo da TV, lida no Identity: é a única fonte, então a primeira requisição logo depois
        // do aceite já vê a TV e a retirada do módulo a tira sem esperar aviso nenhum.
        var followsDefault = !hasMembership && !hasOptOut
            && await accounts.PredatesInvitesOrHoldsModuleAsync(userId, AccessPermissions.TvModule, cancellationToken);
        return Decide(hasMembership, hasOptOut, followsDefault);
    }

    /// <summary>What the scope gives plus the TVs of the PCs the account paired.</summary>
    private IQueryable<ConfiguredTv> VisibleFor(MemberScope scope, Guid userId, IReadOnlyList<string> ownSlugs) => scope switch
    {
        MemberScope.Memberships => db.Tvs.AsNoTracking()
            .Where(t => ownSlugs.Contains(t.AgentSlug) || db.TvMembers.Any(m => m.TvId == t.Id && m.UserId == userId)),
        MemberScope.DefaultTv => db.Tvs.AsNoTracking().Where(t => t.IsDefault || ownSlugs.Contains(t.AgentSlug)),
        _ => db.Tvs.AsNoTracking().Where(t => ownSlugs.Contains(t.AgentSlug)),
    };

    private static readonly System.Linq.Expressions.Expression<Func<ConfiguredTv, TvTarget>> ToTarget =
        tv => new TvTarget(tv.Id, tv.AgentSlug, tv.Name, tv.IsDefault);
}

internal static class TvSelectionEndpointFilter
{
    public static async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var path = context.HttpContext.Request.Path.Value;
        // A lista de permissões pendentes é da conta (todas as TVs dela de uma vez) e não de uma TV escolhida; o pedido
        // (<c>/permission/request</c>) passa pelo filtro e só alcança uma TV que a conta vê.
        if (path is not null && (path.EndsWith("/info", StringComparison.Ordinal)
            || path.StartsWith("/api/v1/tv/config", StringComparison.Ordinal)
            || path.StartsWith("/api/v1/tv/tvs", StringComparison.Ordinal)
            || string.Equals(path.TrimEnd('/'), "/api/v1/tv/permission", StringComparison.Ordinal)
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

        var principal = context.HttpContext.User;
        var isOwner = string.Equals(AccountRoles.Of(principal), AccountRoles.Owner, StringComparison.Ordinal);
        var selected = await context.HttpContext.RequestServices.GetRequiredService<TvSelectionService>()
            .ResolveAsync(userId, isOwner, requestedId, context.HttpContext.RequestAborted);
        if (selected is null)
        {
            return Results.NotFound();
        }

        current.Set(selected);
        return await next(context);
    }
}
