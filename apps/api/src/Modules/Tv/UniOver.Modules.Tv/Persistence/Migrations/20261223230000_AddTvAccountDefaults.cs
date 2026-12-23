using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Starts empty on purpose: an account with no row keeps opening on the installation-wide default TV.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261223230000_AddTvAccountDefaults")]
public partial class AddTvAccountDefaults : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "tv_account_defaults",
            schema: "tv",
            columns: table => new
            {
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                tv_id = table.Column<Guid>(type: "uuid", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_tv_account_defaults", x => x.user_id);
                table.ForeignKey(
                    name: "fk_tv_account_defaults_tvs_tv_id",
                    column: x => x.tv_id,
                    principalSchema: "tv",
                    principalTable: "tvs",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "ix_tv_account_defaults_tv_id", schema: "tv", table: "tv_account_defaults", column: "tv_id");

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "tv_account_defaults", schema: "tv");
    }
}
