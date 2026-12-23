using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

[DbContext(typeof(TvDbContext))]
[Migration("20261223130000_AddTvShareLinks")]
public partial class AddTvShareLinks : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "tv_share_links",
            schema: "tv",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                tv_id = table.Column<Guid>(type: "uuid", nullable: false),
                created_by = table.Column<Guid>(type: "uuid", nullable: false),
                secret_hash = table.Column<byte[]>(type: "bytea", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                used_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                used_by = table.Column<Guid>(type: "uuid", nullable: true),
                revoked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
            },
            constraints: table => table.PrimaryKey("pk_tv_share_links", x => x.id));

        migrationBuilder.CreateIndex(
            name: "ix_tv_share_links_secret_hash", schema: "tv", table: "tv_share_links", column: "secret_hash", unique: true);
        migrationBuilder.CreateIndex(
            name: "ix_tv_share_links_tv_id", schema: "tv", table: "tv_share_links", column: "tv_id");

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "tv_share_links", schema: "tv");
    }
}
