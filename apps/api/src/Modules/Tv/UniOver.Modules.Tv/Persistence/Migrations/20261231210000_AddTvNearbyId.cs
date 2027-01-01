using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds, and fills nothing: a TV that exists has no id until a person chooses it again.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261231210000_AddTvNearbyId")]
public partial class AddTvNearbyId : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<string>(
            name: "nearby_id", schema: "tv", table: "tvs", type: "character varying(64)", maxLength: 64, nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "nearby_id", schema: "tv", table: "tvs");
    }
}
