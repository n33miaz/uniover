using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>
/// Only adds. Nobody wrote down whose old app had the TVs that exist, so each starts with the time of any of them: the join waits for
/// it while another account may reach the TV.
/// </summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261231230000_AddTvSharedForgettingAppAt")]
public partial class AddTvSharedForgettingAppAt : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "shared_forgetting_app_at", schema: "tv", table: "tvs", type: "timestamp with time zone", nullable: true, defaultValueSql: "now()");
        migrationBuilder.Sql("UPDATE tv.tvs SET shared_forgetting_app_at = forgetting_app_at;");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "shared_forgetting_app_at", schema: "tv", table: "tvs");
    }
}
