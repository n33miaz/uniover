using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>
/// Only adds. Every TV that exists starts with the time of this migration, and one the previous version writes, with the time it is
/// written. <c>phones_follow</c> leaves the model and stays in the table, always false for what this version writes: the previous one
/// still reads it, and then refuses the join. A later version drops it.
/// </summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261231180000_AddTvForgettingAppAt")]
public partial class AddTvForgettingAppAt : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "forgetting_app_at", schema: "tv", table: "tvs", type: "timestamp with time zone", nullable: true, defaultValueSql: "now()");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "forgetting_app_at", schema: "tv", table: "tvs");
    }
}
