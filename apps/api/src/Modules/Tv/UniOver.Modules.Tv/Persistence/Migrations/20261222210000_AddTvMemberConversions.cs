using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

[DbContext(typeof(TvDbContext))]
[Migration("20261222210000_AddTvMemberConversions")]
public partial class AddTvMemberConversions : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "tv_member_conversions",
            schema: "tv",
            columns: table => new
            {
                tv_id = table.Column<Guid>(type: "uuid", nullable: false),
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
            },
            constraints: table => table.PrimaryKey("pk_tv_member_conversions", x => new { x.tv_id, x.user_id }));

        migrationBuilder.CreateTable(
            name: "tv_member_removals",
            schema: "tv",
            columns: table => new
            {
                tv_id = table.Column<Guid>(type: "uuid", nullable: false),
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                removed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
            },
            constraints: table => table.PrimaryKey("pk_tv_member_removals", x => new { x.tv_id, x.user_id }));

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "tv_member_conversions", schema: "tv");
        migrationBuilder.DropTable(name: "tv_member_removals", schema: "tv");
    }
}
