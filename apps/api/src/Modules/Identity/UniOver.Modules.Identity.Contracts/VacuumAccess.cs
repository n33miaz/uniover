namespace UniOver.Modules.Identity.Contracts;

/// <summary>The permission of the robot vacuums and the policy that asks for it, as <see cref="ClimateAccess"/>.</summary>
public static class VacuumAccess
{
    /// <summary>Use the robot vacuums: only the ones of the account.</summary>
    public const string Module = "module:vacuum";

    public const string Policy = "permission:" + Module;
}
