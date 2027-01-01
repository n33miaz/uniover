using System.Text.Json.Serialization;
using UniOver.Modules.Tv.Domain;

namespace UniOver.Modules.Tv.Features.Tvs;

/// <summary>
/// <c>IsDefault</c> is the default of the whole installation, the same for everybody. <c>IsAccountDefault</c> marks the one TV this
/// account opens on: the one it chose or, until it chooses, the one it falls back to. <c>IsOwner</c> tells a TV of the account from
/// one shared with it, and <c>AppOnly</c> marks a TV without a PC, which only the app controls, from the network of the TV.
/// <c>SharedBy</c> is the name of who shares it by a family, and <c>Until</c> the first instant without that access (null: no end);
/// both are null for a TV the account also reaches in another way. <c>Away</c> goes with <c>AppOnly</c> when the TV has a PC that is on
/// another TV now: opening it brings the PC back. <c>SameAs</c>, only for its owner, is the TV of a PC that was proven to be this same
/// one, which has no PC: joining the two is safe.
/// </summary>
internal sealed record TvSummary(
    Guid Id, string Name, bool IsDefault, string? AgentSlug, string? Kind, bool Online, IReadOnlyList<string> Capabilities,
    bool AllowBackgroundAppClosing = false, bool FocusModeEnabled = false, bool ShortAnimationsEnabled = false,
    IReadOnlyList<string>? RestrictedBackgroundPackages = null, bool FocusClosesBackground = false,
    bool PermissionNeeded = false, bool AutoMaintenanceEnabled = true,
    string? Brand = null, string? Model = null, string? StandardName = null, string? Nickname = null, TvLink? Link = null,
    bool IsAccountDefault = false, bool IsOwner = false, bool AppOnly = false,
    DateTimeOffset? Until = null, string? SharedBy = null, bool Away = false, Guid? SameAs = null);

/// <summary>The record <c>Id</c>, which had no PC, is now the TV <c>TvId</c> of the same list.</summary>
internal sealed record TvJoined(Guid Id, Guid TvId);

/// <summary>
/// <c>Joined</c> tells where the records that left the list went, only for the TVs in it: an app that linked its pairing to one of
/// them moves the link instead of forgetting the TV.
/// </summary>
internal sealed record TvListResponse(IReadOnlyList<TvSummary> Items, IReadOnlyList<TvJoined>? Joined = null);

/// <summary>
/// A TV on a PC, by <c>AgentSlug</c>, or one the app controls with no PC: then the name, the <c>Family</c> and the
/// <c>DeviceHash</c>, which is the SHA-256, in lowercase hexadecimal, of the id of the account and the identity of the device.
/// Nothing else is told about the TV, and a body with any other field is refused. <c>Separate</c> is the answer of the person to the
/// suggestion that the account already has this TV: it is another one.
/// </summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record CreateTvRequest(
    string? AgentSlug, string? Name, string? Family = null, string? DeviceHash = null, bool? Separate = null);

/// <summary>
/// <c>SameAs</c> goes alone: the owner says that this TV, which has no PC, is the same as that one, which has. That one stays, and
/// is the answer. Only <c>NameFrom</c> may go with it: which of the two gives its name; without it, the one that stays.
/// </summary>
internal sealed record UpdateTvRequest(string? AgentSlug, string? Name, bool? AllowBackgroundAppClosing = null,
    bool? FocusModeEnabled = null, bool? ShortAnimationsEnabled = null, IReadOnlyList<string?>? RestrictedBackgroundPackages = null,
    bool? FocusClosesBackground = null, IReadOnlyList<string?>? FocusPackages = null,
    bool? AutoMaintenanceEnabled = null, Guid? SameAs = null, Guid? NameFrom = null);
internal sealed record TvMemberName(Guid UserId, string DisplayName);

/// <summary>The people this TV was given to, and nobody else. An account that no longer exists has an id and no name.</summary>
internal sealed record TvMembersResponse(IReadOnlyList<Guid> UserIds, IReadOnlyList<TvMemberName> Members);
internal sealed record UpdateTvMembersRequest(IReadOnlyList<Guid>? UserIds);

/// <summary>Uma limpeza como o administrador a vê em Sistema: o que fez, o que pulou e por quê (<c>Reason</c> é um código).</summary>
internal sealed record TvCleanupReportItem(
    string Kind, string Trigger, DateTimeOffset StartedAt, int DurationMs, int? MemoryBeforeMb, int? MemoryAfterMb,
    int ClosedApps, IReadOnlyList<string> ClosedPackages, int? BackgroundProcesses, int? SessionOpenMs, string Result,
    string? Reason);

internal sealed record TvCleanupReportsResponse(IReadOnlyList<TvCleanupReportItem> Items);
/// <summary>
/// O catálogo do Modo Foco de uma TV: os apps que o ligam sozinhos (<c>Packages</c>), a lista de fábrica (<c>Defaults</c>, para
/// "voltar ao padrão") e se o administrador já mudou a lista (<c>IsCustom</c>). Só a conta dona da TV a lê.
/// </summary>
internal sealed record TvFocusCatalogResponse(IReadOnlyList<string> Packages, IReadOnlyList<string> Defaults, bool IsCustom);
internal sealed record TvAppOption(string Package, string Label);
internal sealed record TvAppsResponse(IReadOnlyList<TvAppOption> Items);
