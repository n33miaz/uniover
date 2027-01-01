using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.Modules.Identity.Audit;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.ListAudit;
using UniOver.Modules.Identity.Features.UsageTime;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Identity.Features.Households;

/// <summary>A family the account is in, and what its head sees of the account there: the same reading, so the same numbers.</summary>
/// <param name="Id">The family.</param>
/// <param name="HolderId">The head, who sees it.</param>
internal sealed record MyFamilyUsage(Guid Id, string Name, Guid HolderId, string HolderName, FamilyTime Usage);

/// <summary>A person in the family of someone else, paused or not, while the access has not ended.</summary>
internal sealed record MemberStay(
    Guid HouseholdId, string HouseholdName, Guid HolderId, string HolderName, bool HolderIsOwner, Guid MemberId, DateTimeOffset JoinedAt,
    string Kind, DateTimeOffset? Until);

/// <summary>
/// What the head of a family sees of a member (ADR 0064): the use of the TVs and PCs that are theirs and that they share with the person,
/// since the person joined. What is of the member or of another family is never read. <see cref="IFamilyAccess"/> does not serve here: it
/// leaves out who is paused.
/// </summary>
internal sealed class MemberUsageReader(
    IdentityDbContext db, IEnumerable<IShareableThings> offers, HouseholdShareStore shares, UsageTimeReader times, AuditReader audit,
    TimeProvider time, IOptions<IdentityModuleOptions> options)
{
    /// <summary>The source of the trail of each module that has a time of use.</summary>
    private static readonly Dictionary<string, string> Trails = new(StringComparer.Ordinal)
    {
        [AccessPermissions.TvModule] = "tv",
        [AccessPermissions.PcModule] = "devices",
    };

    public static bool IsTrail(string source) => Trails.ContainsValue(source);

    /// <summary>The time of use of the member, or null for who is not the head of a family the person is in: never says which.</summary>
    public async Task<FamilyTime?> ReadAsync(Guid headId, Guid memberId, CancellationToken ct) =>
        await FindAsync(headId, memberId, ct) is { } stay ? await ReadAsync(stay, ct) : null;

    /// <summary>What the member did with the things, newest first, or null as in <see cref="ReadAsync(Guid, Guid, CancellationToken)"/>.</summary>
    public async Task<AuditPage?> ActivityAsync(Guid headId, Guid memberId, int limit, AuditCursor? after, CancellationToken ct)
    {
        if (await FindAsync(headId, memberId, ct) is not { } stay)
        {
            return null;
        }

        var things = (await ThingsAsync(stay, ct)).ToDictionary(t => Trails[t.Key], t => t.Value, StringComparer.Ordinal);
        var filter = new AuditFilter(stay.JoinedAt, To: null, memberId, Modules: [], Actions: [], Outcome: null, things);
        return await audit.ReadPageAsync(filter, limit, after, hideOrigin: true, ct);
    }

    /// <summary>What each head sees of the account, for the account itself.</summary>
    public async Task<IReadOnlyList<MyFamilyUsage>> OfMemberAsync(Guid memberId, CancellationToken ct)
    {
        var families = new List<MyFamilyUsage>();
        foreach (var stay in await Stays(memberId).ToListAsync(ct))
        {
            families.Add(new MyFamilyUsage(stay.HouseholdId, stay.HouseholdName, stay.HolderId, stay.HolderName, await ReadAsync(stay, ct)));
        }

        return families;
    }

    private async Task<FamilyTime> ReadAsync(MemberStay stay, CancellationToken ct) =>
        await times.DescribeThingsAsync(stay.MemberId, stay.JoinedAt, await ThingsAsync(stay, ct), time.GetUtcNow(), ct);

    private Task<MemberStay?> FindAsync(Guid headId, Guid memberId, CancellationToken ct) =>
        Stays(memberId, headId).SingleOrDefaultAsync(ct);

    /// <param name="headId">Only the family this account holds; null = every one the person is in.</param>
    private IQueryable<MemberStay> Stays(Guid memberId, Guid? headId = null)
    {
        var now = time.GetUtcNow();
        return
            from m in db.HouseholdMembers.AsNoTracking()
            join h in db.Households on m.HouseholdId equals h.Id
            join o in db.Users on h.OwnerUserId equals o.Id
            where m.UserId == memberId && m.RemovedAt == null && (m.Until == null || m.Until > now)
                && h.DeletedAt == null && h.OwnerUserId != memberId && o.DisabledAt == null
                && (headId == null || h.OwnerUserId == headId)
            orderby h.CreatedAt, h.Id
            select new MemberStay(
                h.Id, h.Name, o.Id, o.DisplayName, o.Role == AccountRoles.Owner, m.UserId, m.JoinedAt, m.Kind, m.Until);
    }

    /// <summary>
    /// The things of the head the person receives, by module, with the rules of who receives (<see cref="FamilyRules"/>). Whose each thing is
    /// comes from its module, now. A module with nothing is not in the answer.
    /// </summary>
    private async Task<IReadOnlyDictionary<string, IReadOnlyCollection<Guid>>> ThingsAsync(MemberStay stay, CancellationToken ct)
    {
        var things = new Dictionary<string, IReadOnlyCollection<Guid>>(StringComparer.Ordinal);
        if (!options.Value.Households.Shares)
        {
            return things;
        }

        var held = stay.HolderIsOwner
            ? null
            : await db.UserGrants.Where(g => g.UserId == stay.HolderId).Select(g => g.Permission).ToListAsync(ct);
        StoredShare[] stored =
        [
            .. await shares.ReadAsync(stay.HouseholdId, userId: null, ct),
            .. await shares.ReadAsync(stay.HouseholdId, stay.MemberId, ct),
        ];
        var received = FamilyRules.ReceivedFrom(
            [new StoredMembership(stay.HolderId, stay.Kind, stay.Until, held, stored)], Trails.Keys.ToHashSet(StringComparer.Ordinal));
        foreach (var offer in offers)
        {
            var given = received.Where(r => r.Module == offer.ModulePermission).Select(r => r.Access.ItemId).ToHashSet();
            if (given.Count == 0)
            {
                continue;
            }

            Guid[] ids = [.. (await offer.ListAsync(stay.HolderId, ct)).Select(t => t.Id).Where(id => given.Contains(null) || given.Contains(id))];
            if (ids.Length > 0)
            {
                things[offer.ModulePermission] = ids;
            }
        }

        return things;
    }
}

internal static class MemberUsageEndpoints
{
    public static async Task<IResult> UsageAsync(Guid userId, ICurrentUser current, MemberUsageReader reader, CancellationToken ct) =>
        current.UserId is not { } headId ? IdentityProblems.Unauthenticated()
        : await reader.ReadAsync(headId, userId, ct) is { } usage ? TypedResults.Ok(usage)
        : HouseholdProblems.For(HouseholdStatus.NotFound);

    /// <param name="cursor"><c>nextCursor</c> of the page before.</param>
    public static async Task<IResult> ActivityAsync(
        Guid userId, ICurrentUser current, MemberUsageReader reader, CancellationToken ct, string? cursor = null, int? limit = null)
    {
        if (current.UserId is not { } headId)
        {
            return IdentityProblems.Unauthenticated();
        }

        var errors = new Dictionary<string, string[]>();
        AuditCursor? after = null;
        if (!string.IsNullOrEmpty(cursor) && !(AuditCursor.TryDecode(cursor, out after) && MemberUsageReader.IsTrail(after!.Module)))
        {
            errors["cursor"] = ["Cursor inválido."];
        }

        if (!AuditFilterParser.TryLimit(limit, out var take, errors) || errors.Count > 0)
        {
            return ProblemDetailsExtensions.ValidationProblem(errors);
        }

        return await reader.ActivityAsync(headId, userId, take, after, ct) is { } page
            ? TypedResults.Ok(page)
            : HouseholdProblems.For(HouseholdStatus.NotFound);
    }
}
