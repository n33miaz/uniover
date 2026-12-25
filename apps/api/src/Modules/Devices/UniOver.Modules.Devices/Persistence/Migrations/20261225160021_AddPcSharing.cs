using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// The PCs shared by link (ADR 0050): three new tables and a nullable column, without default, in the trail. Nothing that exists is
    /// rewritten, and the previous API version, which knows none of them, keeps writing the same rows during the swap.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261225160021_AddPcSharing")]
    public partial class AddPcSharing : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "subject_user_id",
                schema: "devices",
                table: "pairing_audit",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "pc_members",
                schema: "devices",
                columns: table => new
                {
                    agent_id = table.Column<Guid>(type: "uuid", nullable: false),
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    scopes = table.Column<int>(type: "integer", nullable: false),
                    granted_by = table.Column<Guid>(type: "uuid", nullable: false),
                    added_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    last_used_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    removed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_pc_members", x => new { x.agent_id, x.user_id });
                    table.ForeignKey(
                        name: "fk_pc_members_agents_agent_id",
                        column: x => x.agent_id,
                        principalSchema: "devices",
                        principalTable: "agents",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "pc_member_shutdowns",
                schema: "devices",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    agent_id = table.Column<Guid>(type: "uuid", nullable: false),
                    user_id = table.Column<Guid>(type: "uuid", nullable: false),
                    asked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    due = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    device_id = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    device_name = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_pc_member_shutdowns", x => x.id);
                    table.ForeignKey(
                        name: "fk_pc_member_shutdowns_pc_members_agent_id_user_id",
                        columns: x => new { x.agent_id, x.user_id },
                        principalSchema: "devices",
                        principalTable: "pc_members",
                        principalColumns: new[] { "agent_id", "user_id" },
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ix_pc_member_shutdowns_agent_id_user_id",
                schema: "devices",
                table: "pc_member_shutdowns",
                columns: new[] { "agent_id", "user_id" });

            migrationBuilder.CreateTable(
                name: "pc_share_links",
                schema: "devices",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    agent_id = table.Column<Guid>(type: "uuid", nullable: false),
                    created_by = table.Column<Guid>(type: "uuid", nullable: false),
                    scopes = table.Column<int>(type: "integer", nullable: false),
                    secret_hash = table.Column<byte[]>(type: "bytea", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    used_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    used_by = table.Column<Guid>(type: "uuid", nullable: true),
                    revoked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_pc_share_links", x => x.id);
                    table.ForeignKey(
                        name: "fk_pc_share_links_agents_agent_id",
                        column: x => x.agent_id,
                        principalSchema: "devices",
                        principalTable: "agents",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ix_pc_members_user_id",
                schema: "devices",
                table: "pc_members",
                column: "user_id");

            migrationBuilder.CreateIndex(
                name: "ix_pc_share_links_agent_id",
                schema: "devices",
                table: "pc_share_links",
                column: "agent_id");

            migrationBuilder.CreateIndex(
                name: "ix_pc_share_links_secret_hash",
                schema: "devices",
                table: "pc_share_links",
                column: "secret_hash",
                unique: true);

            // New tables: the runtime role needs to write in them (granting again what exists changes nothing).
            migrationBuilder.Sql(RuntimeRoleGrants.Sql("devices"));
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "pc_member_shutdowns",
                schema: "devices");

            migrationBuilder.DropTable(
                name: "pc_members",
                schema: "devices");

            migrationBuilder.DropTable(
                name: "pc_share_links",
                schema: "devices");

            migrationBuilder.DropColumn(
                name: "subject_user_id",
                schema: "devices",
                table: "pairing_audit");
        }
    }
}
