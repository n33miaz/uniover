using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>
/// What a household shares and until when each person is in it. Additive: every member that exists is of the family, without an end, and
/// nothing is shared. The index of the members stops being unique, so that an account can be in more than one household.
/// </summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261227180138_AddFamilyShares")]
public partial class AddFamilyShares : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropIndex(
            name: "ix_household_members_user_id",
            schema: "identity",
            table: "household_members");

        migrationBuilder.AddColumn<string>(
            name: "kind",
            schema: "identity",
            table: "household_members",
            type: "character varying(10)",
            maxLength: 10,
            nullable: false,
            defaultValue: "family");

        migrationBuilder.AddColumn<string>(
            name: "length",
            schema: "identity",
            table: "household_members",
            type: "character varying(16)",
            maxLength: 16,
            nullable: true);

        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "paused_at",
            schema: "identity",
            table: "household_members",
            type: "timestamp with time zone",
            nullable: true);

        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "until",
            schema: "identity",
            table: "household_members",
            type: "timestamp with time zone",
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "kind",
            schema: "identity",
            table: "household_invites",
            type: "character varying(10)",
            maxLength: 10,
            nullable: false,
            defaultValue: "family");

        migrationBuilder.AddColumn<string>(
            name: "length",
            schema: "identity",
            table: "household_invites",
            type: "character varying(16)",
            maxLength: 16,
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "shares",
            schema: "identity",
            table: "household_invites",
            type: "jsonb",
            nullable: true);

        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "until",
            schema: "identity",
            table: "household_invites",
            type: "timestamp with time zone",
            nullable: true);

        migrationBuilder.CreateTable(
            name: "household_shares",
            schema: "identity",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                household_id = table.Column<Guid>(type: "uuid", nullable: false),
                user_id = table.Column<Guid>(type: "uuid", nullable: true),
                module = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                item_id = table.Column<Guid>(type: "uuid", nullable: true),
                scopes = table.Column<string[]>(type: "text[]", nullable: false),
                granted_by = table.Column<Guid>(type: "uuid", nullable: false),
                granted_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_household_shares", x => x.id);
                table.ForeignKey(
                    name: "fk_household_shares_households_household_id",
                    column: x => x.household_id,
                    principalSchema: "identity",
                    principalTable: "households",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "ix_households_owner_user_id",
            schema: "identity",
            table: "households",
            column: "owner_user_id",
            unique: true,
            filter: "deleted_at IS NULL");

        migrationBuilder.CreateIndex(
            name: "ix_household_members_user_id",
            schema: "identity",
            table: "household_members",
            column: "user_id",
            filter: "removed_at IS NULL");

        migrationBuilder.CreateIndex(
            name: "ix_household_shares_household_id_user_id_module_item_id",
            schema: "identity",
            table: "household_shares",
            columns: ["household_id", "user_id", "module", "item_id"],
            unique: true)
            .Annotation("Npgsql:NullsDistinct", false);

        migrationBuilder.Sql(RuntimeRoleGrants.Sql(IdentityDbContext.SchemaName));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(
            name: "household_shares",
            schema: "identity");

        migrationBuilder.DropIndex(
            name: "ix_households_owner_user_id",
            schema: "identity",
            table: "households");

        migrationBuilder.DropIndex(
            name: "ix_household_members_user_id",
            schema: "identity",
            table: "household_members");

        migrationBuilder.DropColumn(
            name: "kind",
            schema: "identity",
            table: "household_members");

        migrationBuilder.DropColumn(
            name: "length",
            schema: "identity",
            table: "household_members");

        migrationBuilder.DropColumn(
            name: "paused_at",
            schema: "identity",
            table: "household_members");

        migrationBuilder.DropColumn(
            name: "until",
            schema: "identity",
            table: "household_members");

        migrationBuilder.DropColumn(
            name: "kind",
            schema: "identity",
            table: "household_invites");

        migrationBuilder.DropColumn(
            name: "length",
            schema: "identity",
            table: "household_invites");

        migrationBuilder.DropColumn(
            name: "shares",
            schema: "identity",
            table: "household_invites");

        migrationBuilder.DropColumn(
            name: "until",
            schema: "identity",
            table: "household_invites");

        // Fails while someone is in two households: the previous version keeps one for each account.
        migrationBuilder.CreateIndex(
            name: "ix_household_members_user_id",
            schema: "identity",
            table: "household_members",
            column: "user_id",
            unique: true,
            filter: "removed_at IS NULL");
    }
}
