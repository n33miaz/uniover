using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>Additive: three new tables, nothing that exists changes.</summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261223181457_AddHouseholds")]
public partial class AddHouseholds : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "households",
            schema: "identity",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                name = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: false),
                owner_user_id = table.Column<Guid>(type: "uuid", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                deleted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_households", x => x.id);
            });

        migrationBuilder.CreateTable(
            name: "household_invites",
            schema: "identity",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                household_id = table.Column<Guid>(type: "uuid", nullable: false),
                token_hash = table.Column<byte[]>(type: "bytea", nullable: false),
                created_by = table.Column<Guid>(type: "uuid", nullable: false),
                created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                used_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                used_by = table.Column<Guid>(type: "uuid", nullable: true),
                revoked_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_household_invites", x => x.id);
                table.ForeignKey(
                    name: "fk_household_invites_households_household_id",
                    column: x => x.household_id,
                    principalSchema: "identity",
                    principalTable: "households",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateTable(
            name: "household_members",
            schema: "identity",
            columns: table => new
            {
                household_id = table.Column<Guid>(type: "uuid", nullable: false),
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                joined_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                invited_by = table.Column<Guid>(type: "uuid", nullable: true),
                removed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_household_members", x => new { x.household_id, x.user_id });
                table.ForeignKey(
                    name: "fk_household_members_households_household_id",
                    column: x => x.household_id,
                    principalSchema: "identity",
                    principalTable: "households",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "ix_household_invites_household_id",
            schema: "identity",
            table: "household_invites",
            column: "household_id");

        migrationBuilder.CreateIndex(
            name: "ix_household_invites_token_hash",
            schema: "identity",
            table: "household_invites",
            column: "token_hash",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "ix_household_members_user_id",
            schema: "identity",
            table: "household_members",
            column: "user_id",
            unique: true,
            filter: "removed_at IS NULL");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(
            name: "household_invites",
            schema: "identity");

        migrationBuilder.DropTable(
            name: "household_members",
            schema: "identity");

        migrationBuilder.DropTable(
            name: "households",
            schema: "identity");
    }
}
