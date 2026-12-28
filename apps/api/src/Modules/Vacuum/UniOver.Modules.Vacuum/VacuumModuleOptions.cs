namespace UniOver.Modules.Vacuum;

/// <summary>What can be set in the module, in <c>Modules:Vacuum</c>.</summary>
public sealed class VacuumModuleOptions
{
    public const string SectionName = "Modules:Vacuum";

    /// <summary>Off by default: every route answers 404 (<c>docs/plans/robot-vacuum-family.md</c>).</summary>
    public bool Enabled { get; set; }
}
