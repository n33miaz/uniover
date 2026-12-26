using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// What is still owed to a shutdown left by a member of a shared PC (ADR 0050): the cancellation already decided and the answer of the PC
    /// to the command. A nullable column and one with a constant default: metadata only on Postgres. The rows that exist keep the meaning
    /// they had, and the previous API version, which does not know the columns, keeps writing the same rows during the swap.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261226150000_AddPcShutdownCancelState")]
    public partial class AddPcShutdownCancelState : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "cancel_requested_at",
                schema: "devices",
                table: "pc_member_shutdowns",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "awaiting_reply",
                schema: "devices",
                table: "pc_member_shutdowns",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "cancel_requested_at",
                schema: "devices",
                table: "pc_member_shutdowns");

            migrationBuilder.DropColumn(
                name: "awaiting_reply",
                schema: "devices",
                table: "pc_member_shutdowns");
        }
    }
}
