using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using UniOver.BuildingBlocks.Web;

namespace UniOver.Modules.Identity.Domain;

/// <summary>A part of a day, in minutes from midnight: the start is in, the end is out (1440 is the end of the day).</summary>
public sealed record HourRange(int From, int To);

/// <summary>What one day of the week allows.</summary>
/// <param name="Minutes">Minutes of use in the day; null = as many as wanted, 0 = none.</param>
/// <param name="Hours">When the module may be used, in order and apart from each other; empty = the whole day.</param>
public sealed record DayUsageRule(DayOfWeek Day, int? Minutes, IReadOnlyList<HourRange> Hours);

/// <summary>The rules of one module by day of the week. A day without a rule has no limit.</summary>
public static class UsageRules
{
    public const int DayMinutes = 24 * 60;

    /// <summary>The modules that can have limits.</summary>
    public static IReadOnlyList<string> Modules { get; } = [AccessPermissions.TvModule, AccessPermissions.PcModule];

    public static bool CanLimit(string? module) => module is not null && Modules.Contains(module, StringComparer.Ordinal);

    // Short names: the column is only read by this code.
    private sealed record Stored(
        [property: JsonPropertyName("d")] DayOfWeek Day,
        [property: JsonPropertyName("m")] int? Minutes,
        [property: JsonPropertyName("h")] IReadOnlyList<int[]> Hours);

    public static string Write(IEnumerable<DayUsageRule> days) =>
        JsonSerializer.Serialize(days.Select(d => new Stored(d.Day, d.Minutes, [.. d.Hours.Select(h => new[] { h.From, h.To })])));

    public static IReadOnlyList<DayUsageRule> Read(string json) =>
        [.. (JsonSerializer.Deserialize<List<Stored>>(json) ?? [])
            .Select(d => new DayUsageRule(d.Day, d.Minutes, [.. d.Hours.Select(h => new HourRange(h[0], h[1]))]))];
}

/// <summary>The limits of one person in one module. No line = no limit.</summary>
public sealed class UsageLimit
{
    // Para o EF Core materializar a linha.
    private UsageLimit()
    {
    }

    public Guid UserId { get; private set; }

    public string Module { get; private set; } = string.Empty;

    /// <summary>The days as <see cref="UsageRules.Write"/> leaves them.</summary>
    public string DaysJson { get; private set; } = "[]";

    /// <summary>Who set it last (no foreign key: the record outlives the account).</summary>
    public Guid UpdatedBy { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public static UsageLimit Create(Guid userId, string module, IEnumerable<DayUsageRule> days, Guid by, DateTimeOffset now) =>
        UsageRules.CanLimit(module)
            ? new UsageLimit { UserId = userId, Module = module, DaysJson = UsageRules.Write(days), UpdatedBy = by, UpdatedAt = now }
            : throw new ArgumentException("This module has no limits.", nameof(module));
}

/// <summary>Minutes given for one day, on top of the limit of that day.</summary>
public sealed class UsageExtra
{
    // Para o EF Core materializar a linha.
    private UsageExtra()
    {
    }

    public Guid Id { get; private set; }

    public Guid UserId { get; private set; }

    public string Module { get; private set; } = string.Empty;

    /// <summary>The day in the time zone of the account.</summary>
    public DateOnly Day { get; private set; }

    public int Minutes { get; private set; }

    public Guid GivenBy { get; private set; }

    public DateTimeOffset GivenAt { get; private set; }

    /// <summary>
    /// The id of the gift one request makes: the same request sent again finds the line it already left, whatever became of the first
    /// answer. The minutes are part of it, because another number is another request.
    /// </summary>
    public static Guid IdFor(Guid by, Guid requestKey, Guid userId, string module, int minutes) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes(
            string.Create(CultureInfo.InvariantCulture, $"usage-extra|{by:N}|{requestKey:N}|{userId:N}|{module}|{minutes}"))).AsSpan(0, 16));

    /// <param name="id">From <see cref="IdFor"/>; null for a gift that no request key identifies.</param>
    public static UsageExtra Create(Guid userId, string module, DateOnly day, int minutes, Guid by, DateTimeOffset now, Guid? id = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(minutes);
        return new UsageExtra
        {
            Id = id ?? SharedKernel.IdGenerator.NewId(),
            UserId = userId,
            Module = module,
            Day = day,
            Minutes = minutes,
            GivenBy = by,
            GivenAt = now,
        };
    }
}
