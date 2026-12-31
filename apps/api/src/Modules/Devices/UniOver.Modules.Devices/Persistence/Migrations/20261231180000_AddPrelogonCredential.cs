using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.Modules.Devices.Persistence;

#nullable disable

namespace UniOver.Modules.Devices.Persistence.Migrations
{
    /// <summary>
    /// The credential of the network component of the sign-in screen (ADR 0046): the one in use and the one just issued, only as
    /// hashes. Nullable columns, and the previous API version, which does not know them, keeps writing the same rows during the swap.
    /// </summary>
    [DbContext(typeof(DevicesDbContext))]
    [Migration("20261231180000_AddPrelogonCredential")]
    public partial class AddPrelogonCredential : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            foreach (var column in new[] { "prelogon_credential_hash", "prelogon_pending_hash" })
            {
                migrationBuilder.AddColumn<byte[]>(name: column, schema: "devices", table: "agents", type: "bytea", nullable: true);
                migrationBuilder.CreateIndex(
                    name: "ix_agents_" + column, schema: "devices", table: "agents", column: column, unique: true);
            }
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            foreach (var column in new[] { "prelogon_credential_hash", "prelogon_pending_hash" })
            {
                migrationBuilder.DropIndex(name: "ix_agents_" + column, schema: "devices", table: "agents");
                migrationBuilder.DropColumn(name: column, schema: "devices", table: "agents");
            }
        }
    }
}
