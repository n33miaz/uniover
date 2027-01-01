using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds a table, which the previous version neither reads nor writes.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20270101120000_AddTvPhoneAccess")]
public partial class AddTvPhoneAccess : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "tv_phone_access",
            schema: "tv",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                tv_id = table.Column<Guid>(type: "uuid", nullable: false),
                owner_id = table.Column<Guid>(type: "uuid", nullable: false),
                agent_slug = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: false),
                nearby_id = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                transfer_id = table.Column<Guid>(type: "uuid", nullable: true),
                session_id = table.Column<Guid>(type: "uuid", nullable: false),
                begun_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                may_hold = table.Column<bool>(type: "boolean", nullable: false),
                proven_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                drop_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
            },
            constraints: table => table.PrimaryKey("pk_tv_phone_access", x => x.id));

        migrationBuilder.CreateIndex(name: "ix_tv_phone_access_agent_slug", schema: "tv", table: "tv_phone_access", column: "agent_slug");
        migrationBuilder.CreateIndex(
            name: "ix_tv_phone_access_transfer_id", schema: "tv", table: "tv_phone_access", column: "transfer_id", unique: true);

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "tv_phone_access", schema: "tv");
    }
}
