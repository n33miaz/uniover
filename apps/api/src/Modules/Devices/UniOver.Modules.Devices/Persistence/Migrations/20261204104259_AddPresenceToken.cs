using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddPresenceToken : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "presence_issued_at",
                schema: "devices",
                table: "agents",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<byte[]>(
                name: "presence_pending_hash",
                schema: "devices",
                table: "agents",
                type: "bytea",
                nullable: true);

            migrationBuilder.AddColumn<byte[]>(
                name: "presence_token_hash",
                schema: "devices",
                table: "agents",
                type: "bytea",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "ix_agents_presence_pending_hash",
                schema: "devices",
                table: "agents",
                column: "presence_pending_hash",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_agents_presence_token_hash",
                schema: "devices",
                table: "agents",
                column: "presence_token_hash",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_agents_presence_pending_hash",
                schema: "devices",
                table: "agents");

            migrationBuilder.DropIndex(
                name: "ix_agents_presence_token_hash",
                schema: "devices",
                table: "agents");

            migrationBuilder.DropColumn(
                name: "presence_issued_at",
                schema: "devices",
                table: "agents");

            migrationBuilder.DropColumn(
                name: "presence_pending_hash",
                schema: "devices",
                table: "agents");

            migrationBuilder.DropColumn(
                name: "presence_token_hash",
                schema: "devices",
                table: "agents");
        }
    }
}
