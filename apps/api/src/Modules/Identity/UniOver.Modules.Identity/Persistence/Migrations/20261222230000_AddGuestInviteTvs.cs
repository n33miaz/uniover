using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>Additive: older invites, and the previous version during a deploy, share no TV.</summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261222230000_AddGuestInviteTvs")]
public partial class AddGuestInviteTvs : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<Guid[]>(
            name: "tv_ids",
            schema: "identity",
            table: "guest_invites",
            type: "uuid[]",
            nullable: false,
            defaultValueSql: "'{}'::uuid[]");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "tv_ids", schema: "identity", table: "guest_invites");
    }
}
