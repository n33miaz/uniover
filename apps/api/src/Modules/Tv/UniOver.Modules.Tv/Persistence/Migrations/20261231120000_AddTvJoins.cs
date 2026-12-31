using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>
/// Only adds. A TV that already exists, and one the previous version writes, starts with phones nobody vouched for; when the previous
/// version deletes a TV, the joins into it go along.
/// </summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261231120000_AddTvJoins")]
public partial class AddTvJoins : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<bool>(
            name: "phones_follow", schema: "tv", table: "tvs", type: "boolean", nullable: false, defaultValue: false);

        migrationBuilder.CreateTable(
            name: "tv_joins",
            schema: "tv",
            columns: table => new
            {
                from_id = table.Column<Guid>(type: "uuid", nullable: false),
                into_id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "character varying(60)", maxLength: 60, nullable: false),
                joined_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_tv_joins", x => x.from_id);
                table.ForeignKey(
                    name: "fk_tv_joins_tvs_into_id",
                    column: x => x.into_id,
                    principalSchema: "tv",
                    principalTable: "tvs",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(name: "ix_tv_joins_into_id", schema: "tv", table: "tv_joins", column: "into_id");

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(TvDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(name: "tv_joins", schema: "tv");
        migrationBuilder.DropColumn(name: "phones_follow", schema: "tv", table: "tvs");
    }
}
