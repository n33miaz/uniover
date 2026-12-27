namespace UniOver.Modules.Devices.Domain;

/// <summary>
/// What a member may do on a PC shared with them (ADR 0050). The numbers are stored. Files, unlocking the session and the care of the
/// program have no scope on purpose: they stay with the account that paired the PC.
/// </summary>
[Flags]
public enum PcMemberScopes
{
    None = 0,

    /// <summary>Mouse, keyboard and media. Every share has it.</summary>
    Control = 1,

    /// <summary>See the screen. The account also needs its own <c>pc:screen</c> permission.</summary>
    Screen = 2,

    /// <summary>Turn off, restart, sleep, lock and the other actions of the power route.</summary>
    Power = 4,

    All = Control | Screen | Power,
}

/// <summary>The names the API uses for <see cref="PcMemberScopes"/>.</summary>
public static class PcMemberScopeNames
{
    private static readonly (string Name, PcMemberScopes Scope)[] Names =
        [("control", PcMemberScopes.Control), ("screen", PcMemberScopes.Screen), ("power", PcMemberScopes.Power)];

    public static string[] ToWire(PcMemberScopes scopes) => [.. Names.Where(n => scopes.HasFlag(n.Scope)).Select(n => n.Name)];

    /// <summary>The scopes with these names, and only them: a name that is not a scope of a PC gives nothing.</summary>
    public static PcMemberScopes Known(IReadOnlyCollection<string> names) =>
        Names.Where(n => names.Contains(n.Name, StringComparer.Ordinal)).Aggregate(PcMemberScopes.None, (all, n) => all | n.Scope);

    /// <summary>Null when the list is missing or has a name that is not a scope. <see cref="PcMemberScopes.Control"/> always comes along.</summary>
    public static PcMemberScopes? Parse(IReadOnlyCollection<string?>? names)
    {
        if (names is null)
        {
            return null;
        }

        var scopes = PcMemberScopes.Control;
        foreach (var name in names)
        {
            var known = Names.FirstOrDefault(n => string.Equals(n.Name, name, StringComparison.Ordinal)).Scope;
            if (known == PcMemberScopes.None)
            {
                return null;
            }

            scopes |= known;
        }

        return scopes;
    }
}
