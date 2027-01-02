using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace UniOver.Modules.Vacuum.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddCarrierTransfer : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "transfer_id",
                schema: "vacuum",
                table: "carriers",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "transfer_session",
                schema: "vacuum",
                table: "carriers",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "transfer_until",
                schema: "vacuum",
                table: "carriers",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "transfer_id",
                schema: "vacuum",
                table: "carriers");

            migrationBuilder.DropColumn(
                name: "transfer_session",
                schema: "vacuum",
                table: "carriers");

            migrationBuilder.DropColumn(
                name: "transfer_until",
                schema: "vacuum",
                table: "carriers");
        }
    }
}
