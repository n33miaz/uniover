using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// The address another PC targets to wake this one (ADR 0027). Nullable column, no default and no index: metadata only on
    /// Postgres, and the previous API version, which does not know it, keeps writing the same rows during the swap.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261224010000_AddAgentWakeMac")]
    public partial class AddAgentWakeMac : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "wake_mac",
                schema: "devices",
                table: "agents",
                type: "character varying(17)",
                maxLength: 17,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "wake_mac",
                schema: "devices",
                table: "agents");
        }
    }
}
