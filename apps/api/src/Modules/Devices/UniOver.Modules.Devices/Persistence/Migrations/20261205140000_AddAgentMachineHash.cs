using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// Identidade do PC no pedido e no agente (ADR 0030). Colunas anuláveis, sem padrão e sem índice: no Postgres é só
    /// metadado, sem reescrever nem travar as tabelas além do instante da troca.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261205140000_AddAgentMachineHash")]
    public partial class AddAgentMachineHash : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "machine_hash",
                schema: "devices",
                table: "pairings",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "machine_hash",
                schema: "devices",
                table: "agents",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "machine_hash",
                schema: "devices",
                table: "pairings");

            migrationBuilder.DropColumn(
                name: "machine_hash",
                schema: "devices",
                table: "agents");
        }
    }
}
