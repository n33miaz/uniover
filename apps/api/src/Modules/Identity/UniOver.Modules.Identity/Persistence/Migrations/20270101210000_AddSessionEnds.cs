using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>Additive: one new table with the daily counts of ended sessions; nothing that exists changes.</summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20270101210000_AddSessionEnds")]
public partial class AddSessionEnds : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "session_ends",
            schema: "identity",
            columns: table => new
            {
                day = table.Column<DateOnly>(type: "date", nullable: false),
                reason = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                browser = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                platform = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                installed = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: false),
                count = table.Column<long>(type: "bigint", nullable: false)
            },
            constraints: table => table.PrimaryKey(
                "pk_session_ends", x => new { x.day, x.reason, x.browser, x.platform, x.installed }));

        // New table: the runtime role needs DML on it (the grant is idempotent and does not touch what already exists).
        migrationBuilder.Sql(RuntimeRoleGrants.Sql("identity"));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "session_ends", schema: "identity");
    }
}
