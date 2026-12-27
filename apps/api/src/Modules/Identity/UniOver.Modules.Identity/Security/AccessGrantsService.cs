using System.Collections.Concurrent;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.UsageTime;
using UniOver.Modules.Identity.Persistence;

namespace UniOver.Modules.Identity.Security;

/// <summary>
/// Diz o que cada conta pode fazer AGORA, lendo do banco (papel, conta ativa e <c>user_grants</c>): nenhuma permissão
/// vem do JWT. A resposta fica num cache em memória de prazo curto por conta (o mesmo prazo e a mesma opção da revogação
/// do convidado, <see cref="IdentityModuleOptions.GuestStatusCacheSeconds"/>, padrão 30 s), porque a TV e o Treino
/// conferem isso a cada chamada e o banco não pode ser consultado a cada tecla.
/// <para>
/// Mudança vale em até esse prazo: quando as permissões mudam ou o acesso é revogado NESTA instância,
/// <see cref="Invalidate"/> apaga a conta do cache e vale na hora; em outra instância, em até 30 s. O dono tem todas as
/// permissões (sem linhas de concessão). Conta inexistente, revogada ou com erro de leitura: nada (falha fechada, e o
/// erro nunca vai para o cache).
/// </para>
/// <para>
/// The limits of use (ADR 0051) are checked here too, in <see cref="HasAsync"/>: every module already asks it, in its routes, in its
/// open streams and in its direct channels. <see cref="GetAsync"/> keeps telling what was granted, so a module out of its time is
/// explained by the screen instead of disappearing.
/// </para>
/// <para>
/// What a family shares comes in the same reading (<see cref="FamilyRules"/>) and is kept with it, each with its end: every question
/// compares the end with the clock, also when the answer is in memory, so no job closes an access.
/// </para>
/// Cache em memória do próprio módulo, atrás da porta <see cref="IAccessGrants"/>; a instância é do contêiner.
/// </summary>
internal sealed partial class AccessGrantsService(
    IServiceScopeFactory scopes,
    TimeProvider time,
    IOptions<IdentityModuleOptions> options,
    UsageGate usage,
    ILogger<AccessGrantsService> logger) : IAccessGrants, IFamilyAccess
{
    private const int PruneAbove = 512;

    // Só o tipo da exceção: a mensagem de driver pode trazer detalhes de conexão. Nenhum id de conta no log.
    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível ler as permissões ({ErrorType}): acesso negado por precaução.")]
    private static partial void LogReadFailed(ILogger logger, string errorType);

    // The gate reads the limits by itself, so nobody is let in by this failure alone.
    [LoggerMessage(Level = LogLevel.Warning, Message = "Não foi possível ler os limites de tempo de uso ou o que vem da família ({ErrorType}): só as permissões da conta valem.")]
    private static partial void LogExtrasFailed(ILogger logger, string errorType);

    private static readonly string[] None = [];

    private readonly ConcurrentDictionary<Guid, Entry> _cache = new();

    // Sobe a cada invalidação. Uma leitura que começou antes de uma invalidação não grava no cache o que leu (podia ser
    // o valor antigo): sem isto, uma leitura em voo desfaria a invalidação por até um prazo inteiro.
    private long _epoch;

    // The modules that offer their things: fixed while the process runs, so they are asked only once.
    private volatile HashSet<string>? _offered;

    private sealed record Entry(Account Account, IReadOnlySet<string> Lookup, DateTimeOffset Expires)
    {
        public bool Has(string permission, DateTimeOffset now) =>
            Lookup.Contains(permission) || Account.Received.Any(r => r.IsInForce(now) && r.Permissions.Contains(permission, StringComparer.Ordinal));
    }

    /// <param name="Limited">The modules in which the account has, or may have, a limit of use: the ones <see cref="UsageGate"/> is asked about.</param>
    /// <param name="Received">What families share with the account, with the ends that may have passed since the reading.</param>
    private sealed record Account(
        IReadOnlyList<string> Permissions, IReadOnlyList<string> Limited, bool ManagesPeople, IReadOnlyList<Received> Received);

    private sealed record Stored(
        string Role, DateTimeOffset? DisabledAt, DateTimeOffset? PausedAt, DateTimeOffset? PeopleManagerSince,
        IReadOnlyList<string> Granted, IReadOnlyList<string> Limited, string? Families);

    private static readonly Account Nothing = new(None, None, false, []);

    public async Task<bool> HasAsync(Guid userId, string permission, CancellationToken cancellationToken = default)
    {
        if (!PermissionCatalog.IsKnown(permission))
        {
            return false;
        }

        var entry = await LoadAsync(userId, cancellationToken);
        return entry.Has(permission, time.GetUtcNow()) && (await ClosedAsync(userId, permission, entry, cancellationToken)) is null;
    }

    public async Task<bool> HasOwnAsync(Guid userId, string permission, CancellationToken cancellationToken = default)
    {
        var entry = await LoadAsync(userId, cancellationToken);
        return entry.Lookup.Contains(permission) && (await ClosedAsync(userId, permission, entry, cancellationToken)) is null;
    }

    public async Task<IReadOnlyList<ReceivedAccess>> ReceivedAsync(
        Guid userId, string modulePermission, CancellationToken cancellationToken = default)
    {
        var received = (await LoadAsync(userId, cancellationToken)).Account.Received;
        var now = time.GetUtcNow();
        return [.. received.Where(r => r.Module == modulePermission && r.IsInForce(now)).Select(r => r.Access)];
    }

    /// <summary>Whether the account is an administrator of people now. The owner is not one: they do not need to be.</summary>
    public async Task<bool> ManagesPeopleAsync(Guid userId, CancellationToken cancellationToken = default) =>
        (await LoadAsync(userId, cancellationToken)).Account.ManagesPeople;

    /// <summary>
    /// The limit that stands between the account and a permission it HAS: the module and what the limits say. Null when the permission
    /// is missing (the limit is not the reason) or when nothing closes it now.
    /// </summary>
    public async Task<(string Module, UsageVerdict Verdict)?> ClosedByLimitAsync(
        Guid userId, string permission, CancellationToken cancellationToken = default)
    {
        var entry = await LoadAsync(userId, cancellationToken);
        return entry.Has(permission, time.GetUtcNow()) ? await ClosedAsync(userId, permission, entry, cancellationToken) : null;
    }

    private async Task<(string Module, UsageVerdict Verdict)?> ClosedAsync(
        Guid userId, string permission, Entry entry, CancellationToken cancellationToken)
    {
        var module = AccessPermissions.RequiredModule(permission) ?? permission;
        return entry.Account.Limited.Contains(module, StringComparer.Ordinal)
            && await usage.CheckAsync(userId, module, cancellationToken) is { IsOpen: false } verdict
                ? (module, verdict)
                : null;
    }

    public async Task<IReadOnlyList<string>> GetAsync(Guid userId, CancellationToken cancellationToken = default)
    {
        var entry = await LoadAsync(userId, cancellationToken);
        var now = time.GetUtcNow();
        return entry.Account.Received.Count == 0 ? entry.Account.Permissions : [.. PermissionCatalog.All.Where(p => entry.Has(p, now))];
    }

    /// <summary>Esquece a conta já: a próxima conferência lê o banco. Chamar depois do commit de quem mudou as permissões ou revogou.</summary>
    public void Invalidate(Guid userId)
    {
        Interlocked.Increment(ref _epoch);
        _cache.TryRemove(userId, out _);
    }

    private async Task<Entry> LoadAsync(Guid userId, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        if (_cache.TryGetValue(userId, out var cached) && cached.Expires > now)
        {
            return cached;
        }

        var epoch = Interlocked.Read(ref _epoch);
        Account account;
        try
        {
            account = await ReadAsync(userId, cancellationToken);
        }
#pragma warning disable CA1031 // Falha fechada: sem conseguir ler, nada é concedido (e nada é gravado no cache).
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            LogReadFailed(logger, ex.GetType().Name);
            return new Entry(Nothing, new HashSet<string>(), now);
        }

        var entry = new Entry(
            account, new HashSet<string>(account.Permissions, StringComparer.Ordinal), now + options.Value.GuestStatusCacheLifetime);
        if (Interlocked.Read(ref _epoch) == epoch)
        {
            Store(userId, entry, now);
        }

        return entry;
    }

    private async Task<Account> ReadAsync(Guid userId, CancellationToken cancellationToken)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityDbContext>();

        _offered ??= scope.ServiceProvider.GetServices<IShareableThings>().Select(t => t.ModulePermission).ToHashSet(StringComparer.Ordinal);
        var account = await ReadStoredAsync(db, userId, _offered.Count > 0 && options.Value.Households.Shares, cancellationToken);

        // Conta que não existe (apagada à mão) ou revogada não tem nada.
        if (account is null || account.DisabledAt is not null || account.PausedAt is not null)
        {
            return Nothing;
        }

        var received = account.Families is { } families
            ? FamilyRules.ReceivedFrom(JsonSerializer.Deserialize<List<StoredMembership>>(families, JsonSerializerOptions.Web)!, _offered)
            : [];

        // O dono tem tudo e não tem linhas de concessão.
        if (string.Equals(account.Role, AccountRoles.Owner, StringComparison.Ordinal))
        {
            return new Account(PermissionCatalog.All, None, false, received);
        }

        if (!string.Equals(account.Role, AccountRoles.Guest, StringComparison.Ordinal))
        {
            return Nothing;
        }

        // A segunda trava: ação sem o módulo dela e permissão que saiu do catálogo não valem, mesmo gravadas.
        return new Account(PermissionRules.Effective(account.Granted), account.Limited, account.PeopleManagerSince is not null, received);
    }

    /// <summary>
    /// The account, its permissions, its limits and what it receives in one command. If that fails, only the permissions are read, so that
    /// a failure of the rest takes none of them away: nothing is received, and every module that can have a limit then counts as limited, the gate looks for
    /// itself, and it alone decides what a failure to count means. A failure of the permissions goes to the caller, who refuses.
    /// </summary>
    private async Task<Stored?> ReadStoredAsync(IdentityDbContext db, Guid userId, bool withFamilies, CancellationToken cancellationToken)
    {
        var account = db.Users.AsNoTracking().Where(u => u.Id == userId);
        try
        {
            if (!withFamilies)
            {
                return await account
                    .Select(u => new Stored(
                        u.Role, u.DisabledAt, u.PausedAt, u.PeopleManagerSince,
                        db.UserGrants.Where(g => g.UserId == u.Id).Select(g => g.Permission).ToList(),
                        db.UsageLimits.Where(l => l.UserId == u.Id).Select(l => l.Module).ToList(),
                        null))
                    .SingleOrDefaultAsync(cancellationToken);
            }

            var families = FamiliesOf(db, userId, time.GetUtcNow());
            return await account
                .Select(u => new Stored(
                    u.Role, u.DisabledAt, u.PausedAt, u.PeopleManagerSince,
                    db.UserGrants.Where(g => g.UserId == u.Id).Select(g => g.Permission).ToList(),
                    db.UsageLimits.Where(l => l.UserId == u.Id).Select(l => l.Module).ToList(),
                    families.FirstOrDefault()))
                .SingleOrDefaultAsync(cancellationToken);
        }
#pragma warning disable CA1031 // Tried again with the permissions alone; what fails then is not caught here.
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            var stored = await account
                .Select(u => new Stored(
                    u.Role, u.DisabledAt, u.PausedAt, u.PeopleManagerSince,
                    db.UserGrants.Where(g => g.UserId == u.Id).Select(g => g.Permission).ToList(),
                    UsageRules.Modules,
                    null))
                .SingleOrDefaultAsync(cancellationToken);
            LogExtrasFailed(logger, ex.GetType().Name);
            return stored;
        }
    }

    /// <summary>
    /// The families the account is in as one text (JSON), in the shape of <see cref="StoredMembership"/>: one value inside the query of the
    /// permissions, where rows would multiply the ones of the permissions and of the limits. A holder who is paused goes on giving.
    /// </summary>
    private static IQueryable<string?> FamiliesOf(IdentityDbContext db, Guid userId, DateTimeOffset now) =>
        db.Database.SqlQuery<string?>(
            $"""
            SELECT jsonb_agg(jsonb_build_object(
                'holderId', h.owner_user_id,
                'kind', m.kind,
                'until', m.until,
                'held', CASE WHEN o.role = {AccountRoles.Owner} THEN NULL ELSE COALESCE(
                    (SELECT jsonb_agg(g.permission) FROM identity.user_grants g WHERE g.user_id = o.id), '[]') END,
                'shares', COALESCE(
                    (SELECT jsonb_agg(jsonb_build_object(
                        'forPerson', s.user_id IS NOT NULL, 'module', s.module, 'itemId', s.item_id, 'scopes', s.scopes))
                    FROM identity.household_shares s
                    WHERE s.household_id = h.id AND (s.user_id IS NULL OR s.user_id = m.user_id)), '[]')))::text AS "Value"
            FROM identity.household_members m
            JOIN identity.households h ON h.id = m.household_id AND h.deleted_at IS NULL
            JOIN identity.users o ON o.id = h.owner_user_id AND o.disabled_at IS NULL
            WHERE m.user_id = {userId} AND h.owner_user_id <> m.user_id
                AND m.removed_at IS NULL AND m.paused_at IS NULL AND (m.until IS NULL OR m.until > {now})
            """);

    private void Store(Guid userId, Entry entry, DateTimeOffset now)
    {
        if (_cache.Count > PruneAbove)
        {
            foreach (var (key, value) in _cache)
            {
                if (value.Expires <= now)
                {
                    _cache.TryRemove(key, out _);
                }
            }
        }

        _cache[userId] = entry;
    }
}
