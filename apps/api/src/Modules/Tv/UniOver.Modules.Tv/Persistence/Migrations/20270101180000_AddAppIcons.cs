using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds a table, which the previous version neither reads nor writes.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20270101180000_AddAppIcons")]
public partial class AddAppIcons : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "app_icons",
            schema: "tv",
            columns: table => new
            {
                owner_id = table.Column<Guid>(type: "uuid", nullable: false),
                package = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: false),
                icon_mime = table.Column<string>(type: "character varying(20)", maxLength: 20, nullable: false),
                icon_data = table.Column<byte[]>(type: "bytea", nullable: false),
                icon_sha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
            },
            constraints: table => table.PrimaryKey("pk_app_icons", x => new { x.owner_id, x.package }));

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "app_icons", schema: "tv");
    }
}
