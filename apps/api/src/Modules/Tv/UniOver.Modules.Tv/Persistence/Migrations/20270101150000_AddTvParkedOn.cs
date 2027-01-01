using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds, and fills nothing: no TV was left by its PC before this version.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20270101150000_AddTvParkedOn")]
public partial class AddTvParkedOn : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<string>(
            name: "parked_on", schema: "tv", table: "tvs", type: "character varying(40)", maxLength: 40, nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "parked_on", schema: "tv", table: "tvs");
    }
}
