using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>Additive: a new table and an index; the version of the API that is running neither reads nor writes them.</summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261226190000_AddDeviceRefresh")]
public partial class AddDeviceRefresh : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.CreateTable(
            name: "device_refresh_challenges",
            schema: "identity",
            columns: table => new
            {
                id = table.Column<Guid>(type: "uuid", nullable: false),
                key_hash = table.Column<byte[]>(type: "bytea", nullable: false),
                nonce_hash = table.Column<byte[]>(type: "bytea", nullable: false),
                expires_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                consumed_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true)
            },
            constraints: table => table.PrimaryKey("pk_device_refresh_challenges", x => x.id));

        migrationBuilder.CreateIndex(
            name: "ix_device_refresh_challenges_expires_at",
            schema: "identity",
            table: "device_refresh_challenges",
            column: "expires_at");

        migrationBuilder.CreateIndex(
            name: "ix_refresh_device_keys_public_key",
            schema: "identity",
            table: "refresh_device_keys",
            column: "public_key");

        // New table: the runtime role needs DML on it (the grant is idempotent and does not touch what already exists).
        migrationBuilder.Sql(RuntimeRoleGrants.Sql("identity"));
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropTable(
            name: "device_refresh_challenges",
            schema: "identity");

        migrationBuilder.DropIndex(
            name: "ix_refresh_device_keys_public_key",
            schema: "identity",
            table: "refresh_device_keys");
    }
}
