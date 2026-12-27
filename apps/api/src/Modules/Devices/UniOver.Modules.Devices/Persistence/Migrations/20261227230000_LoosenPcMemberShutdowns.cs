using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// A shutdown left by who received the PC from a family (ADR 0058) has no member row to point to: the foreign key goes away. No row
    /// changes, and the previous API version, which writes only for members, goes on working without it.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261227230000_LoosenPcMemberShutdowns")]
    public partial class LoosenPcMemberShutdowns : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_pc_member_shutdowns_pc_members_agent_id_user_id",
                schema: "devices",
                table: "pc_member_shutdowns");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                """
                DELETE FROM devices.pc_member_shutdowns s
                WHERE NOT EXISTS (SELECT 1 FROM devices.pc_members m WHERE m.agent_id = s.agent_id AND m.user_id = s.user_id);
                """);

            migrationBuilder.AddForeignKey(
                name: "fk_pc_member_shutdowns_pc_members_agent_id_user_id",
                schema: "devices",
                table: "pc_member_shutdowns",
                columns: new[] { "agent_id", "user_id" },
                principalSchema: "devices",
                principalTable: "pc_members",
                principalColumns: new[] { "agent_id", "user_id" },
                onDelete: ReferentialAction.Cascade);
        }
    }
}
