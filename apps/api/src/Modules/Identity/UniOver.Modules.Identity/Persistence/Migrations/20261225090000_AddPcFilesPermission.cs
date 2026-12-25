using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Identity.Persistence.Migrations;

/// <summary>O catálogo gravado passa a conhecer <c>pc:files</c>. Nenhuma linha muda: a permissão nasce só do administrador.</summary>
[DbContext(typeof(IdentityDbContext))]
[Migration("20261225090000_AddPcFilesPermission")]
public partial class AddPcFilesPermission : Migration
{
    private const string Before =
        "'module:tv', 'tv:control', 'tv:power', 'tv:launch', 'tv:edit-shortcuts', 'tv:history', 'module:training', 'module:shopping', 'module:pc', 'pc:screen'";

    private const string After = Before + ", 'pc:files'";

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql(Recreate(After, "NOT VALID"));
        migrationBuilder.Sql("ALTER TABLE identity.user_grants VALIDATE CONSTRAINT ck_user_grants_permission;", suppressTransaction: true);
        migrationBuilder.Sql("ALTER TABLE identity.guest_invites VALIDATE CONSTRAINT ck_guest_invites_permissions;", suppressTransaction: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("DELETE FROM identity.user_grants WHERE permission = 'pc:files';");

        // Convite só com ela ficaria vazio, e a restrição exige ao menos um item: ele sai (sem o módulo do PC não concedia nada).
        migrationBuilder.Sql(
            "DELETE FROM identity.guest_invites WHERE cardinality(array_remove(permissions, 'pc:files')) = 0;");
        migrationBuilder.Sql(
            "UPDATE identity.guest_invites SET permissions = array_remove(permissions, 'pc:files') WHERE 'pc:files' = ANY(permissions);");
        migrationBuilder.Sql(Recreate(Before, string.Empty));
    }

    private static string Recreate(string permissions, string validity) => $"""
        ALTER TABLE identity.user_grants DROP CONSTRAINT IF EXISTS ck_user_grants_permission;
        ALTER TABLE identity.user_grants ADD CONSTRAINT ck_user_grants_permission
            CHECK (permission IN ({permissions})) {validity};
        ALTER TABLE identity.guest_invites DROP CONSTRAINT IF EXISTS ck_guest_invites_permissions;
        ALTER TABLE identity.guest_invites ADD CONSTRAINT ck_guest_invites_permissions
            CHECK (cardinality(permissions) > 0 AND permissions <@ ARRAY[{permissions}]::text[]) {validity};
        """;
}
