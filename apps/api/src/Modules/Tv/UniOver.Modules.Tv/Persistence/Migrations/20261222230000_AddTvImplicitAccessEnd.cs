using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

[DbContext(typeof(TvDbContext))]
[Migration("20261222230000_AddTvImplicitAccessEnd")]
public partial class AddTvImplicitAccessEnd : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "tv_implicit_access_end",
            schema: "tv",
            columns: table => new
            {
                id = table.Column<short>(type: "smallint", nullable: false),
                finished_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_tv_implicit_access_end", x => x.id);
                table.CheckConstraint("ck_tv_implicit_access_end_only_row", "id = 1");
            });

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "tv_implicit_access_end", schema: "tv");
    }
}
