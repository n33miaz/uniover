using System;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// Quando o agente abriu a conexão mais nova. Coluna anulável, sem padrão e sem índice: no Postgres é só metadado, e a
    /// instância anterior, que não a conhece, segue gravando a mesma linha durante a troca.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261223180000_AddAgentConnectedAt")]
    public partial class AddAgentConnectedAt : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "connected_at",
                schema: "devices",
                table: "agent_presence_snapshots",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "connected_at",
                schema: "devices",
                table: "agent_presence_snapshots");
        }
    }
}
