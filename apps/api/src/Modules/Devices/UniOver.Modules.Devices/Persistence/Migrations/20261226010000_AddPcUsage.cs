using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// The time of use of the PC (ADR 0051): one new table. The trail has no line for the mouse, the keys and the texts, nor for how much a
    /// direct channel carried, so it cannot answer. Nothing that exists changes, and the previous API version ignores it.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261226010000_AddPcUsage")]
    public partial class AddPcUsage : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "pc_usage",
                schema: "devices",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    agent_id = table.Column<Guid>(type: "uuid", nullable: false),
                    started_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    last_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    actions = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table => table.PrimaryKey("pk_pc_usage", x => x.id));

            migrationBuilder.CreateIndex(
                name: "ix_pc_usage_user_id_last_at",
                schema: "devices",
                table: "pc_usage",
                columns: new[] { "user_id", "last_at" });

            // New table: the runtime role needs to write in it (granting again what exists changes nothing).
            migrationBuilder.Sql(RuntimeRoleGrants.Sql("devices"));
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder) =>
            migrationBuilder.DropTable(
                name: "pc_usage",
                schema: "devices");
    }
}
