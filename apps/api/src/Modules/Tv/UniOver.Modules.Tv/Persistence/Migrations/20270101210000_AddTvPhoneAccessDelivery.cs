using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>Only adds a column. The default fills it for the previous version, which neither reads nor writes it.</summary>
[DbContext(typeof(TvDbContext))]
[Migration("20270101210000_AddTvPhoneAccessDelivery")]
public partial class AddTvPhoneAccessDelivery : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<Guid>(
            name: "delivery_id", schema: "tv", table: "tv_phone_access", type: "uuid", nullable: false, defaultValueSql: "gen_random_uuid()");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "delivery_id", schema: "tv", table: "tv_phone_access");
    }
}
