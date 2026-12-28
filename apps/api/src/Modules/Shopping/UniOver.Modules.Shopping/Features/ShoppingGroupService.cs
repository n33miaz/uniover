using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Npgsql;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Shopping.Domain;
using UniOver.Modules.Shopping.Persistence;

namespace UniOver.Modules.Shopping.Features;

/// <summary>What an account reaches in the module at the instant of the question.</summary>
/// <param name="Own">Whether the module is stored in the account: without it only what was received is reached.</param>
/// <param name="Received">The lists of other people, in the order in which one opens by default.</param>
internal sealed record ShoppingAccess(Guid UserId, bool Own, IReadOnlyList<ReceivedAccess> Received)
{
    /// <summary>Whose lists are reached, the one that opens by default first: the one of the family comes before the person's own.</summary>
    public Guid[] Holders { get; } = [.. Received.Select(r => r.HolderId).Distinct(), .. Own ? [UserId] : Array.Empty<Guid>()];
}

/// <summary>The list that is open for an account.</summary>
/// <param name="IsOwner">Whether the account created the group. Never true for what was received.</param>
/// <param name="IsReceived">It came from a family: the account uses the list and is not in the group.</param>
/// <param name="IsOnlyOne">The account receives nothing, so a write that does not name its group can only be for this one.</param>
internal sealed record OpenList(Guid GroupId, Guid OwnerUserId, bool IsOwner, bool IsReceived, bool IsOnlyOne);

/// <summary>
/// Diz qual é o grupo de quem chama. É a ÚNICA fonte do grupo para as rotas do módulo: um grupo vindo do cliente só serve
/// para recusar a escrita feita para outro. No primeiro acesso, cria o grupo e torna a pessoa dona dele.
/// <para>
/// The list of a family is asked to the Identity at each check and is never stored here: it is the group whose holder still created it
/// and is in it. <c>shopping.members</c> says which list is the person's own, also when it is the group of somebody else.
/// </para>
/// </summary>
internal sealed class ShoppingGroupService(
    ShoppingDbContext db, TimeProvider time, IFamilyAccess family, IAccessGrants grants, IOptions<ShoppingModuleOptions> options)
{
    /// <summary>The list that is open, created on the first access; null when the account has none to open.</summary>
    public async Task<OpenList?> GetForUserAsync(Guid userId, CancellationToken cancellationToken)
    {
        var access = await AccessAsync(userId, cancellationToken);
        return await FindAsync(access, cancellationToken) is { } member ? Describe(access, member)
            : access.Own ? Describe(access, await CreateAsync(userId, cancellationToken))
            : null;
    }

    /// <summary>As <see cref="GetForUserAsync"/>, without creating: for who checks again with the group locked.</summary>
    public async Task<OpenList?> FindForUserAsync(Guid userId, CancellationToken cancellationToken)
    {
        var access = await AccessAsync(userId, cancellationToken);
        return await FindAsync(access, cancellationToken) is { } member ? Describe(access, member) : null;
    }

    /// <summary>The person's own list when it is the group named, whichever is open; it never creates one.</summary>
    public async Task<OpenList?> FindOwnAsync(Guid userId, Guid groupId, CancellationToken cancellationToken)
    {
        var access = await AccessAsync(userId, cancellationToken);
        return access.Own && await OwnMemberAsync(userId, cancellationToken) is { } own && own.GroupId == groupId
            ? Describe(access, own)
            : null;
    }

    /// <summary>The person's own list, whichever is open; null when the module is not stored in the account.</summary>
    public async Task<ShoppingMember?> OwnAsync(Guid userId, CancellationToken cancellationToken) =>
        (await AccessAsync(userId, cancellationToken)).Own
            ? await OwnMemberAsync(userId, cancellationToken) ?? await CreateAsync(userId, cancellationToken)
            : null;

    /// <summary>What the account reaches now. Everything comes from the memory of the permissions, compared with the clock of the server.</summary>
    public async Task<ShoppingAccess> AccessAsync(Guid userId, CancellationToken cancellationToken)
    {
        if (!options.Value.Family)
        {
            return new ShoppingAccess(userId, true, []);
        }

        var received = await family.ReceivedAsync(userId, AccessPermissions.ShoppingModule, cancellationToken);
        return new ShoppingAccess(
            userId,
            await grants.HasOwnAsync(userId, AccessPermissions.ShoppingModule, cancellationToken),
            [.. received.OrderBy(r => r.Until is not null).ThenBy(r => r.HolderId)]);
    }

    /// <summary>
    /// The groups the account reaches, the open one first, each by the row of whose list it is. Who is already in the group of a holder
    /// goes on being in it by their own row, which gives more than what is received.
    /// </summary>
    public IQueryable<ShoppingMember> Reached(ShoppingAccess access)
    {
        var (userId, own) = (access.UserId, access.Own);
        var alive = db.Members.AsNoTracking().Where(x => x.DeletedAt == null);
        if (access.Received.Count == 0)
        {
            return alive.Where(x => own && x.UserId == userId);
        }

        var holders = access.Holders;
        var whole = access.Received.Where(r => r.ItemId is null).Select(r => r.HolderId).ToArray();
        var items = access.Received.Select(r => r.ItemId).OfType<Guid>().ToArray();
        return alive
            .Where(x => holders.Contains(x.UserId)
                && (x.UserId == userId
                    || (x.IsOwner
                        && (whole.Contains(x.UserId) || items.Contains(x.GroupId))
                        && !(own && db.Members.Any(me => me.GroupId == x.GroupId && me.UserId == userId && me.DeletedAt == null)))))
            .OrderByDescending(x => db.OpenLists.Any(o => o.UserId == userId && o.HolderId == x.UserId))
            .ThenBy(x => Array.IndexOf(holders, x.UserId));
    }

    /// <summary>
    /// Opens the list of a holder, or the person's own with null. The choice is stored only while it is not the default. Null when the
    /// account does not reach that list, whether it exists or not.
    /// </summary>
    public async Task<OpenList?> OpenAsync(Guid userId, Guid? holderId, CancellationToken cancellationToken)
    {
        var mine = holderId is null || holderId == userId;
        if (mine && await OwnAsync(userId, cancellationToken) is null)
        {
            return null;
        }

        var access = await AccessAsync(userId, cancellationToken);
        var reached = await Reached(access).Include(x => x.Group).ToListAsync(cancellationToken);
        if (reached.Find(x => mine ? x.UserId == userId : x.Group!.OwnerUserId == holderId) is not { } chosen)
        {
            return null;
        }

        if (chosen == reached.MinBy(x => Array.IndexOf(access.Holders, x.UserId)))
        {
            await db.OpenLists.Where(x => x.UserId == userId).ExecuteDeleteAsync(cancellationToken);
        }
        else
        {
            await db.Database.ExecuteSqlAsync(
                $"""
                INSERT INTO "shopping"."open_lists" (user_id, holder_id) VALUES ({userId}, {chosen.UserId})
                ON CONFLICT (user_id) DO UPDATE SET holder_id = EXCLUDED.holder_id
                """,
                cancellationToken);
        }

        return Describe(access, chosen);
    }

    private static OpenList Describe(ShoppingAccess access, ShoppingMember member)
    {
        var own = member.UserId == access.UserId;
        return new OpenList(member.GroupId, member.Group!.OwnerUserId, own && member.IsOwner, !own, access.Received.Count == 0);
    }

    private Task<ShoppingMember?> FindAsync(ShoppingAccess access, CancellationToken cancellationToken) =>
        Reached(access).Include(x => x.Group).FirstOrDefaultAsync(cancellationToken);

    private Task<ShoppingMember?> OwnMemberAsync(Guid userId, CancellationToken cancellationToken) =>
        db.Members.AsNoTracking().Include(x => x.Group).SingleOrDefaultAsync(x => x.UserId == userId && x.DeletedAt == null, cancellationToken);

    private async Task<ShoppingMember> CreateAsync(Guid userId, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var group = new ShoppingGroup { Id = Guid.CreateVersion7(), OwnerUserId = userId, CreatedAt = now };
        var created = new ShoppingMember { GroupId = group.Id, UserId = userId, IsOwner = true, CreatedAt = now, Group = group };
        db.Groups.Add(group);
        db.Members.Add(created);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            // Dois primeiros acessos ao mesmo tempo (ou um convite que chegou no meio): vale a participação que assentou.
            db.ChangeTracker.Clear();
            return await OwnMemberAsync(userId, cancellationToken) ?? throw new InvalidOperationException("A participação no grupo de compras não assentou.", ex);
        }

        db.ChangeTracker.Clear();
        return created;
    }
}

/// <summary>The one thing the module gives to a family: the list of the group the holder created and is in.</summary>
internal sealed class ShoppingThings(ShoppingGroupService groups) : IShareableThings
{
    public string ModulePermission => AccessPermissions.ShoppingModule;

    public async Task<IReadOnlyList<ShareableThing>> ListAsync(Guid holderId, CancellationToken cancellationToken = default) =>
        await groups.OwnAsync(holderId, cancellationToken) is { IsOwner: true } own ? [new ShareableThing(own.GroupId, "Lista de Compras")] : [];
}
