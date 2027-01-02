namespace UniOver.Modules.Vacuum;

/// <summary>What can be set in the module, in <c>Modules:Vacuum</c>.</summary>
public sealed class VacuumModuleOptions
{
    public const string SectionName = "Modules:Vacuum";

    /// <summary>Off, every route answers 404. The <c>appsettings.json</c> of the Host turns it on (<c>docs/plans/robot-vacuum-family.md</c>).</summary>
    public bool Enabled { get; set; }

    /// <summary>Off, no robot is given to the family and what was given before is not reached.</summary>
    public bool Family { get; set; } = true;
}
