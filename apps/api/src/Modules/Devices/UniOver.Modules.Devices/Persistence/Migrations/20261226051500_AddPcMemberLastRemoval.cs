using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// The latest removal of a member of a shared PC, kept when the access comes back (ADR 0050). Nullable column, no default and no
    /// index: metadata only on Postgres, and the previous API version, which does not know it, keeps writing the same rows during the swap.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261226051500_AddPcMemberLastRemoval")]
    public partial class AddPcMemberLastRemoval : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder) =>
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "last_removed_at",
                schema: "devices",
                table: "pc_members",
                type: "timestamp with time zone",
                nullable: true);

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder) =>
            migrationBuilder.DropColumn(
                name: "last_removed_at",
                schema: "devices",
                table: "pc_members");
    }
}
