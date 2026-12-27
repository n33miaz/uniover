using System.Text.Json.Serialization;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;

namespace UniOver.Modules.Identity.Features.Households;

internal sealed record HouseholdNameRequest(string? Name);

internal sealed record HouseholdTokenRequest(string? Token);

/// <param name="Name">The name of the new account.</param>
internal sealed record HouseholdNewAccountRequest(string? Token, string? Name, string? Email, string? Password);

/// <param name="Module">The permission of the module (<c>module:tv</c>).</param>
/// <param name="ItemId">The thing; absent = everything of the holder in the module, also what comes later.</param>
/// <param name="Scopes">What may be done. Empty only for one person: nothing of this module, whatever the family has.</param>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record HouseholdShareChoice(string Module, Guid? ItemId, IReadOnlyList<string> Scopes);

/// <param name="Shares">Everything the family has from now on.</param>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record HouseholdSharesRequest(IReadOnlyList<HouseholdShareChoice>? Shares);

/// <param name="Kind"><c>family</c> or <c>guest</c>.</param>
/// <param name="Length">A choice: <c>hours:1</c> to <c>hours:12</c>, <c>day</c>, <c>weekend</c>, <c>week</c>, <c>month</c>,
/// <c>date:2027-01-31</c> or <c>forever</c>. The server computes the end: an instant is refused.</param>
/// <param name="Shares">What is chosen for the person who accepts; absent = nothing of their own.</param>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record HouseholdInviteRequest(string? Kind, string? Length, IReadOnlyList<HouseholdShareChoice>? Shares = null);

/// <summary>What changes for one person, as in the invite; what is absent stays as it is.</summary>
/// <param name="Shares">Everything chosen for the person from now on; empty = what the family has.</param>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record HouseholdMemberRequest(string? Kind = null, string? Length = null, IReadOnlyList<HouseholdShareChoice>? Shares = null);

/// <param name="Own">The family the account holds; null while there is none.</param>
/// <param name="Others">The families of other people the account is in, also paused or after the end.</param>
internal sealed record HouseholdsResponse(HouseholdResponse? Own, IReadOnlyList<HouseholdResponse> Others);

/// <param name="Role"><c>owner</c> or <c>member</c>: the role of who asks.</param>
/// <param name="Members">Everybody, for the holder and the people of the family; only the holder and themselves for a guest and for who
/// is paused or ended.</param>
/// <param name="Shares">What the whole family has; null for who does not hold it.</param>
internal sealed record HouseholdResponse(
    Guid Id, string Name, string Role, IReadOnlyList<HouseholdMemberResponse> Members, IReadOnlyList<HouseholdShareChoice>? Shares);

/// <summary>A person. From <paramref name="Kind"/> on, null for who is neither the holder nor the person.</summary>
/// <param name="Until">The first instant without the access, which may have passed; null = no end.</param>
/// <param name="Length">The choice that gave the end, which extending repeats.</param>
/// <param name="Shares">What was chosen only for the person; null for who does not hold the family.</param>
internal sealed record HouseholdMemberResponse(
    Guid UserId, string DisplayName, bool IsOwner, DateTimeOffset JoinedAt, string? Kind, DateTimeOffset? Until, string? Length,
    bool? Paused, IReadOnlyList<HouseholdShareChoice>? Shares);

/// <param name="Scopes">What the holder can give in the module.</param>
internal sealed record HouseholdModuleResponse(string Module, IReadOnlyList<string> Scopes, IReadOnlyList<ShareableThing> Things);

/// <param name="At">When the invite was used, read under the lock of the household.</param>
internal sealed record HouseholdJoined(Household Household, DateTimeOffset At);

/// <param name="Token">The secret of the link: only here, once.</param>
internal sealed record HouseholdInviteCreatedResponse(Guid Id, string Token, DateTimeOffset ExpiresAt);

internal sealed record HouseholdInviteResponse(Guid Id, DateTimeOffset CreatedAt, DateTimeOffset ExpiresAt, string Kind, string? Length);

/// <param name="Until">The end for who accepts now; null = no end.</param>
/// <param name="Modules">The modules the person will use.</param>
internal sealed record HouseholdInvitePreviewResponse(
    string Name, DateTimeOffset ExpiresAt, string Kind, DateTimeOffset? Until, IReadOnlyList<string> Modules);
