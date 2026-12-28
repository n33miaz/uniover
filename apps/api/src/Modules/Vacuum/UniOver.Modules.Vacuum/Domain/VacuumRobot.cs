using System.Globalization;
using System.Text;

namespace UniOver.Modules.Vacuum.Domain;

/// <summary>A robot of an account, by an id of the API.</summary>
public sealed class VacuumRobot
{
    public const int NameMaxLength = 60;

    public const int MaxPerAccount = 20;

    /// <summary>A SHA-256 in lowercase hexadecimal, as the app writes it.</summary>
    public const int HashLength = 64;

    public Guid Id { get; set; }

    public Guid OwnerId { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>Tells this robot from the others of the same account, and says nothing in another one.</summary>
    public string Hash { get; set; } = string.Empty;

    public DateTimeOffset CreatedAt { get; set; }

    /// <summary>The name without the spaces around it; null when it is empty, long or has a character that is not seen.</summary>
    public static string? CleanName(string? raw)
    {
        var name = raw?.Trim() ?? string.Empty;
        return name.Length is > 0 and <= NameMaxLength && !name.EnumerateRunes().Any(IsUnseen) ? name : null;
    }

    public static bool IsHash(string? value) => value is { Length: HashLength } && value.All(char.IsAsciiHexDigitLower);

    private static bool IsUnseen(Rune rune) =>
        rune == Rune.ReplacementChar
        || Rune.GetUnicodeCategory(rune) is UnicodeCategory.Control or UnicodeCategory.Format
            or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator;
}

/// <summary>A line of the trail: who did what to which robot. Never its name nor its hash.</summary>
public sealed class VacuumRobotAuditEntry
{
    public Guid Id { get; set; }

    public string Event { get; set; } = string.Empty;

    public Guid ActorUserId { get; set; }

    /// <summary>Without a foreign key: the line stays after the robot is removed.</summary>
    public Guid RobotId { get; set; }

    /// <summary>What a command asked for, by the id of the control; null in what is not a command.</summary>
    public string? Control { get; set; }

    /// <summary>How a command ended: <c>done</c>, <c>uncertain</c> or the code of the refusal; null in what is not a command.</summary>
    public string? Outcome { get; set; }

    public DateTimeOffset OccurredAt { get; set; }
}
