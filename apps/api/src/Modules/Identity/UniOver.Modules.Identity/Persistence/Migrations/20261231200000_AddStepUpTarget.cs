using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>
/// The target of a confirmation, for the actions confirmed one target at a time. Nullable columns without a default: the version of
/// the API that is running does not know them and keeps writing the same rows, which stay worth for the actions without a target.
/// </summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261231200000_AddStepUpTarget")]
public partial class AddStepUpTarget : Migration
{
    private static readonly string[] _tables = ["webauthn_challenges", "step_up_confirmations"];

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        foreach (var table in _tables)
        {
            migrationBuilder.AddColumn<Guid>(name: "target", schema: "identity", table: table, type: "uuid", nullable: true);
        }
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        foreach (var table in _tables)
        {
            migrationBuilder.DropColumn(name: "target", schema: "identity", table: table);
        }
    }
}
