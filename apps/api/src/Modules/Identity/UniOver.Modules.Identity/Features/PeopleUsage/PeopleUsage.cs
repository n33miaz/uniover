using System.Security.Claims;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.Preferences;
using UniOver.Modules.Identity.Persistence;
using UniOver.SharedKernel.Usage;

namespace UniOver.Modules.Identity.Features.PeopleUsage;

/// <summary>Quantas vezes algo aconteceu nos últimos 7 e 30 dias.</summary>
internal sealed record PersonUsageCounts(int Last7Days, int Last30Days);

/// <summary>Como a pessoa deixou a Início, para o dono saber o que ela vê ao abrir o app.</summary>
/// <param name="State">
/// <c>custom</c>: personalizou (a lista vem em <paramref name="Entries"/>) · <c>default</c>: já abriu
/// uma versão que sincroniza, mas nunca personalizou · <c>unknown</c>: nunca abriu depois da sincronização existir.
/// </param>
/// <param name="Entries">A lista guardada (módulo e se aparece), na ordem escolhida; vazia fora de <c>custom</c>.</param>
internal sealed record PersonHome(string State, IReadOnlyList<HomeEntry> Entries);

/// <summary>
/// O uso de uma conta como o dono o vê: o último acesso e as sessões ativas (do próprio Identity) e as contagens que os
/// outros módulos entregam pelas portas, mais a disposição da Início. Nunca leva e-mail, IP, tecla nem conteúdo de treino.
/// </summary>
/// <param name="LastAccessAt">Último uso de uma sessão (renovação do acesso); nulo se a conta nunca entrou.</param>
/// <param name="ActiveSessions">Sessões que ainda valem (famílias de refresh sem uso, revogação ou vencimento).</param>
/// <param name="TvCommands">Comandos que chegaram à TV (tecla, texto, app, ligar, desligar).</param>
/// <param name="Workouts">Treinos terminados, pela data em que começaram.</param>
internal sealed record PersonUsage(
    Guid Id,
    string DisplayName,
    string Role,
    DateTimeOffset? DisabledAt,
    DateTimeOffset? LastAccessAt,
    int ActiveSessions,
    PersonUsageCounts TvCommands,
    PersonUsageCounts Workouts,
    PersonHome Home);

/// <summary>
/// Junta o uso por pessoa. Mora no Identity porque as contas e as sessões são dele; os outros módulos entram só pela
/// porta <see cref="IPersonUsageSource"/> (SharedKernel), sem que o Identity conheça o módulo nem a tabela.
/// </summary>
internal sealed class PeopleUsageHandler(
    IdentityDbContext db, IEnumerable<IPersonUsageSource> sources, TimeProvider time)
{
    /// <param name="onlyManageable">Only the accounts an administrator of people manages: neither the owner nor another administrator.</param>
    public async Task<IReadOnlyList<PersonUsage>> HandleAsync(bool onlyManageable, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var since7 = now.AddDays(-7);
        var since30 = now.AddDays(-30);

        var people = await db.Users.AsNoTracking()
            .Where(u => !onlyManageable || (u.Role == AccountRoles.Guest && u.PeopleManagerSince == null))
            .OrderBy(u => u.Role).ThenBy(u => u.CreatedAt)
            .Select(u => new { u.Id, u.DisplayName, u.Role, u.DisabledAt })
            .ToListAsync(cancellationToken);
        var ids = people.ConvertAll(p => p.Id);

        var lastAccess = await db.RefreshTokens.AsNoTracking()
            .Where(t => ids.Contains(t.UserId))
            .GroupBy(t => t.UserId)
            .Select(g => new { UserId = g.Key, At = g.Max(t => t.UsedAt ?? t.CreatedAt) })
            .ToDictionaryAsync(r => r.UserId, r => r.At, cancellationToken);

        var sessions = await db.RefreshTokens.AsNoTracking()
            .Where(t => ids.Contains(t.UserId) && t.UsedAt == null && t.RevokedAt == null && t.ExpiresAt > now)
            .GroupBy(t => t.UserId)
            .Select(g => new { UserId = g.Key, Count = g.Select(t => t.FamilyId).Distinct().Count() })
            .ToDictionaryAsync(r => r.UserId, r => r.Count, cancellationToken);

        var homes = await db.AccountPreferences.AsNoTracking()
            .Where(p => ids.Contains(p.UserId) && p.Version > 0)
            .Select(p => new { p.UserId, p.HomeJson })
            .ToDictionaryAsync(p => p.UserId, p => p.HomeJson, cancellationToken);

        // O app que sincroniza também informa o aparelho a cada entrada e renovação: quem tem esse dado já abriu a versão nova.
        var seen = (await db.RefreshTokens.AsNoTracking()
            .Where(t => ids.Contains(t.UserId) && t.ClientPlatform != null)
            .Select(t => t.UserId).Distinct()
            .ToListAsync(cancellationToken)).ToHashSet();

        var counts = new Dictionary<string, IReadOnlyDictionary<Guid, UsageCount>>(StringComparer.Ordinal);
        foreach (var source in sources)
        {
            counts[source.Key] = await source.CountAsync(ids, since7, since30, cancellationToken);
        }

        return [.. people.Select(p => new PersonUsage(
            p.Id,
            p.DisplayName,
            p.Role,
            p.DisabledAt,
            lastAccess.TryGetValue(p.Id, out var at) ? at : null,
            sessions.GetValueOrDefault(p.Id),
            Of(counts, UsageKeys.TvCommands, p.Id),
            Of(counts, UsageKeys.Workouts, p.Id),
            HomeOf(p.Id, homes, seen)))];
    }

    private static PersonHome HomeOf(Guid id, Dictionary<Guid, string?> homes, HashSet<Guid> seen)
    {
        if (homes.TryGetValue(id, out var json) && PreferencesHandler.ReadHome(json) is { } entries)
        {
            return new PersonHome("custom", [.. entries]);
        }

        return new PersonHome(homes.ContainsKey(id) || seen.Contains(id) ? "default" : "unknown", []);
    }

    private static PersonUsageCounts Of(Dictionary<string, IReadOnlyDictionary<Guid, UsageCount>> counts, string key, Guid id) =>
        counts.TryGetValue(key, out var byUser) && byUser.TryGetValue(id, out var value)
            ? new PersonUsageCounts(value.Last7Days, value.Last30Days)
            : new PersonUsageCounts(0, 0);
}

internal static class PeopleUsageEndpoint
{
    public static void MapPeopleUsage(this IEndpointRouteBuilder group) =>
        group.MapGet("/people-usage", HandleAsync)
            .RequireAuthorization(IdentityAuth.PeopleManagerPolicy)
            .Produces<IReadOnlyList<PersonUsage>>()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

    private static async Task<IResult> HandleAsync(
        ClaimsPrincipal principal, PeopleUsageHandler handler, CancellationToken cancellationToken) =>
        TypedResults.Ok(await handler.HandleAsync(AccountRoles.Of(principal) != AccountRoles.Owner, cancellationToken));
}
