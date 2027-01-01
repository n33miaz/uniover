using System.Buffers;
using UniOver.Modules.Devices.Features.PcControl;

namespace UniOver.Modules.Devices.Features.RemoteIce;

/// <summary>
/// Relay keys to reach a PC from any network (<c>Modules:Devices:RemoteIce</c>, ADR 0060). Off by default; without the provider key the
/// API answers with no server and the channel stays direct.
/// </summary>
public sealed class RemoteIceOptions
{
    /// <summary>The most the ceiling may be, in GB: the provider gives 1,000 a month and charges for the rest, with no cap of its own.</summary>
    public const int MaxMonthlyGigabytes = 950;

    /// <summary>
    /// What each key takes from the ceiling, used or not: 100 Mbps (where the provider starts to drop packets) for <see cref="MaxValidity"/>
    /// is 11.6 GB. A constant, so that changing the configuration never makes the keys already issued look smaller.
    /// </summary>
    public const int ReservedGigabytes = 12;

    private const string LettersAndDigits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

    private static readonly SearchValues<char> KeyIdCharacters = SearchValues.Create(LettersAndDigits + "-_");

    /// <summary>What a bearer token may have (RFC 6750); the padding at the end is checked apart.</summary>
    private static readonly SearchValues<char> TokenCharacters = SearchValues.Create(LettersAndDigits + "-._~+/");

    /// <summary>The ceiling looks back this much, so it holds whatever day the month of the provider starts.</summary>
    public static readonly TimeSpan Window = TimeSpan.FromDays(31);

    /// <summary>A key lasts as long as the channel can: the relay drops the connection when the key ends.</summary>
    internal static readonly TimeSpan MaxValidity = PcRtcHandler.MaxLifetime + PcRtcSessions.TokenLifetime;

    /// <summary>
    /// The switch. With a provider key and <c>false</c>, every request is refused and audited; the direct channel is not touched. Alone it
    /// issues nothing: see <see cref="AcceptEstimatedCeiling"/>.
    /// </summary>
    public bool Enabled { get; set; }

    /// <summary>
    /// The owner accepts that <see cref="MonthlyGigabytes"/> limits the keys by an estimate: nothing enforces bytes at the provider, so real
    /// use can pass it and the provider can charge for the excess. With <c>false</c> the switch stays off whatever <see cref="Enabled"/> says.
    /// </summary>
    public bool AcceptEstimatedCeiling { get; set; }

    /// <summary>ASCII letters, digits, <c>-</c> and <c>_</c>. Any other character counts as no key: see <see cref="MalformedOptions"/>.</summary>
    public string KeyId { get; set; } = string.Empty;

    /// <summary>Secret: comes from the environment, never from the repository. A line break at the end counts as no key, like in the id.</summary>
    public string ApiToken { get; set; } = string.Empty;

    /// <summary>
    /// GB of all accounts in <see cref="Window"/>, as an estimate: it limits how many keys are issued (<see cref="ReservedGigabytes"/> each),
    /// not the bytes that go through the relay.
    /// </summary>
    public int MonthlyGigabytes { get; set; } = 900;

    public int PerAccountPerDay { get; set; } = 10;

    /// <summary>Keys alive at the same time for one account, and for one PC.</summary>
    public int Concurrent { get; set; } = 3;

    /// <summary>Both values are there and a request can carry them.</summary>
    internal bool HasKey => !string.IsNullOrWhiteSpace(KeyId) && !string.IsNullOrWhiteSpace(ApiToken) && MalformedOptions.Count == 0;

    /// <summary>The names of the values of the key that are not set.</summary>
    internal IReadOnlyList<string> MissingOptions =>
    [
        .. string.IsNullOrWhiteSpace(KeyId) ? [nameof(KeyId)] : Array.Empty<string>(),
        .. string.IsNullOrWhiteSpace(ApiToken) ? [nameof(ApiToken)] : Array.Empty<string>(),
    ];

    /// <summary>
    /// The options with a character that an address or a header does not accept: the names, never the values. It is not part of
    /// <see cref="IsValid"/>, because a bad key leaves only this feature off and the API still starts.
    /// </summary>
    internal IReadOnlyList<string> MalformedOptions =>
    [
        .. IsMalformed(KeyId, KeyIdCharacters) ? [nameof(KeyId)] : Array.Empty<string>(),
        .. IsMalformedToken(ApiToken) ? [nameof(ApiToken)] : Array.Empty<string>(),
    ];

    internal bool Issues => Enabled && AcceptEstimatedCeiling;

    internal static bool IsValid(RemoteIceOptions o) =>
        o.MonthlyGigabytes is >= 0 and <= MaxMonthlyGigabytes && o.PerAccountPerDay >= 1 && o.Concurrent >= 1;

    private static bool IsMalformed(ReadOnlySpan<char> value, SearchValues<char> accepted) =>
        !value.IsWhiteSpace() && value.ContainsAnyExcept(accepted);

    /// <summary>A blank token is not set; anything else needs a character before the padding.</summary>
    private static bool IsMalformedToken(ReadOnlySpan<char> token)
    {
        var body = token.TrimEnd('=');
        return !token.IsWhiteSpace() && (body.IsWhiteSpace() || body.ContainsAnyExcept(TokenCharacters));
    }
}
