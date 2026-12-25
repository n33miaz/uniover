using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>Additive: two nullable columns in the accounts and two new tables; nothing that exists changes.</summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261225160923_AddPeopleManagerAndUsageLimits")]
public partial class AddPeopleManagerAndUsageLimits : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<DateTimeOffset>(
            name: "people_manager_since",
            schema: "identity",
            table: "users",
            type: "timestamp with time zone",
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "time_zone",
            schema: "identity",
            table: "users",
            type: "character varying(64)",
            maxLength: 64,
            nullable: true);

        migrationBuilder.CreateTable(
            name: "usage_extras",
            schema: "identity",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                module = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                day = table.Column<DateOnly>(type: "date", nullable: false),
                minutes = table.Column<int>(type: "integer", nullable: false),
                given_by = table.Column<Guid>(type: "uuid", nullable: false),
                given_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_usage_extras", x => x.id);
                table.ForeignKey(
                    name: "fk_usage_extras_users_user_id",
                    column: x => x.user_id,
                    principalSchema: "identity",
                    principalTable: "users",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateTable(
            name: "usage_limits",
            schema: "identity",
            columns: table => new
            {
                user_id = table.Column<Guid>(type: "uuid", nullable: false),
                module = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                days_json = table.Column<string>(type: "jsonb", nullable: false),
                updated_by = table.Column<Guid>(type: "uuid", nullable: false),
                updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("pk_usage_limits", x => new { x.user_id, x.module });
                table.ForeignKey(
                    name: "fk_usage_limits_users_user_id",
                    column: x => x.user_id,
                    principalSchema: "identity",
                    principalTable: "users",
                    principalColumn: "id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "ix_usage_extras_user_id_day",
            schema: "identity",
            table: "usage_extras",
            columns: ["user_id", "day"]);

        // New tables: the runtime role needs DML on them (the grant is idempotent and does not touch what already exists).
        migrationBuilder.Sql(RuntimeRoleGrants.Sql("identity"));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(
            name: "usage_extras",
            schema: "identity");

        migrationBuilder.DropTable(
            name: "usage_limits",
            schema: "identity");

        migrationBuilder.DropColumn(
            name: "people_manager_since",
            schema: "identity",
            table: "users");

        migrationBuilder.DropColumn(
            name: "time_zone",
            schema: "identity",
            table: "users");
    }
}
