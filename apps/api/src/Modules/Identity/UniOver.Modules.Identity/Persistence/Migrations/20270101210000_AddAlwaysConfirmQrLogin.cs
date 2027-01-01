using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>
/// The option to always confirm a QR sign-in. Additive, with a default in the database: the version of the API that is running
/// keeps inserting rows without the column, and they come out with the option off.
/// </summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20270101210000_AddAlwaysConfirmQrLogin")]
public partial class AddAlwaysConfirmQrLogin : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<bool>(
            name: "always_confirm_qr_login", schema: "identity", table: "account_preferences", type: "boolean", nullable: false, defaultValue: false);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "always_confirm_qr_login", schema: "identity", table: "account_preferences");
    }
}
