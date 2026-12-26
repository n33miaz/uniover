using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds a column: nobody connected a TV through a shared PC before it.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261226120000_AddTvMemberConnectedOn")]
public partial class AddTvMemberConnectedOn : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<string>(
            name: "connected_on", schema: "tv", table: "tv_members", type: "text", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "connected_on", schema: "tv", table: "tv_members");
    }
}
