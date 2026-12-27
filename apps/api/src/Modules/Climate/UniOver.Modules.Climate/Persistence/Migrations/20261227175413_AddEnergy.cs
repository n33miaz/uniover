using System;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

#nullable disable

namespace UniOver.Modules.Climate.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddEnergy : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateOnly>(
                name: "energy_read_until",
                schema: "climate",
                table: "units",
                type: "date",
                nullable: true);

            migrationBuilder.AddColumn<bool>(
                name: "energy_supported",
                schema: "climate",
                table: "units",
                type: "boolean",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "name",
                schema: "climate",
                table: "units",
                type: "text",
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "kwh_price",
                schema: "climate",
                table: "connections",
                type: "numeric(6,4)",
                precision: 6,
                scale: 4,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "energy_days",
                schema: "climate",
                columns: table => new
                {
                    unit_id = table.Column<Guid>(type: "uuid", nullable: false),
                    day = table.Column<DateOnly>(type: "date", nullable: false),
                    wh = table.Column<decimal>(type: "numeric(12,3)", precision: 12, scale: 3, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_energy_days", x => new { x.unit_id, x.day });
                    table.ForeignKey(
                        name: "fk_energy_days_units_unit_id",
                        column: x => x.unit_id,
                        principalSchema: "climate",
                        principalTable: "units",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.Sql(RuntimeRoleGrants.Sql("climate"));
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "energy_days",
                schema: "climate");

            migrationBuilder.DropColumn(
                name: "energy_read_until",
                schema: "climate",
                table: "units");

            migrationBuilder.DropColumn(
                name: "energy_supported",
                schema: "climate",
                table: "units");

            migrationBuilder.DropColumn(
                name: "name",
                schema: "climate",
                table: "units");

            migrationBuilder.DropColumn(
                name: "kwh_price",
                schema: "climate",
                table: "connections");
        }
    }
}
