using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds columns: the rows that exist keep their access and read as <c>manual</c>, with no grantor.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261223200000_AddTvMemberSource")]
public partial class AddTvMemberSource : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<string>(
            name: "source", schema: "tv", table: "tv_members", type: "text", nullable: false, defaultValue: "manual");
        migrationBuilder.AddColumn<Guid>(
            name: "granted_by", schema: "tv", table: "tv_members", type: "uuid", nullable: true);
        migrationBuilder.AddColumn<Guid>(
            name: "household_id", schema: "tv", table: "tv_members", type: "uuid", nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "household_id", schema: "tv", table: "tv_members");
        migrationBuilder.DropColumn(name: "granted_by", schema: "tv", table: "tv_members");
        migrationBuilder.DropColumn(name: "source", schema: "tv", table: "tv_members");
    }
}
