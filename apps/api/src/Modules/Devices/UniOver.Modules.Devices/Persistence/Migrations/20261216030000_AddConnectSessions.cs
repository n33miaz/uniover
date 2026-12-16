using UniOver.BuildingBlocks.Persistence;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>As instalações abertas na página de conectar. Tabela nova e vazia: nada do que existe é tocado.</summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261216030000_AddConnectSessions")]
    public partial class AddConnectSessions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "connect_sessions",
                schema: "devices",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    guest = table.Column<bool>(type: "boolean", nullable: false),
                    ip = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    ticket_hash = table.Column<byte[]>(type: "bytea", nullable: true),
                    ticket_expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    linked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    agent_id = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_connect_sessions", x => x.id);
                    table.ForeignKey(
                        name: "fk_connect_sessions_agents_agent_id",
                        column: x => x.agent_id,
                        principalSchema: "devices",
                        principalTable: "agents",
                        principalColumn: "id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateIndex(
                name: "ix_connect_sessions_agent_id",
                schema: "devices",
                table: "connect_sessions",
                column: "agent_id");

            migrationBuilder.CreateIndex(
                name: "ix_connect_sessions_expires_at",
                schema: "devices",
                table: "connect_sessions",
                column: "expires_at");

            migrationBuilder.CreateIndex(
                name: "ix_connect_sessions_ticket_hash",
                schema: "devices",
                table: "connect_sessions",
                column: "ticket_hash",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_connect_sessions_user_id",
                schema: "devices",
                table: "connect_sessions",
                column: "user_id");

            // Tabela nova: o papel runtime precisa de DML nela (a concessão é idempotente e não toca o que já existe).
            migrationBuilder.Sql(RuntimeRoleGrants.Sql("devices"));
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "connect_sessions",
                schema: "devices");
        }
    }
}
