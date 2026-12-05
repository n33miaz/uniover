using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace UniOver.Modules.Identity.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class MakePcScreenGrantable : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "ck_user_grants_permission",
                schema: "identity",
                table: "user_grants");

            migrationBuilder.DropCheckConstraint(
                name: "ck_guest_invites_permissions",
                schema: "identity",
                table: "guest_invites");

            migrationBuilder.AddCheckConstraint(
                name: "ck_user_grants_permission",
                schema: "identity",
                table: "user_grants",
                sql: "permission IN ('module:tv', 'tv:control', 'tv:power', 'tv:launch', 'tv:edit-shortcuts', 'tv:history', 'module:training', 'module:shopping', 'module:pc', 'pc:screen')");

            migrationBuilder.AddCheckConstraint(
                name: "ck_guest_invites_permissions",
                schema: "identity",
                table: "guest_invites",
                sql: "cardinality(permissions) > 0 AND permissions <@ ARRAY['module:tv', 'tv:control', 'tv:power', 'tv:launch', 'tv:edit-shortcuts', 'tv:history', 'module:training', 'module:shopping', 'module:pc', 'pc:screen']::text[]");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("DELETE FROM identity.user_grants WHERE permission = 'pc:screen';");
            migrationBuilder.Sql(
                "UPDATE identity.guest_invites SET permissions = array_remove(permissions, 'pc:screen') WHERE 'pc:screen' = ANY(permissions);");

            migrationBuilder.DropCheckConstraint(
                name: "ck_user_grants_permission",
                schema: "identity",
                table: "user_grants");

            migrationBuilder.DropCheckConstraint(
                name: "ck_guest_invites_permissions",
                schema: "identity",
                table: "guest_invites");

            migrationBuilder.AddCheckConstraint(
                name: "ck_user_grants_permission",
                schema: "identity",
                table: "user_grants",
                sql: "permission IN ('module:tv', 'tv:control', 'tv:power', 'tv:launch', 'tv:edit-shortcuts', 'tv:history', 'module:training', 'module:shopping', 'module:pc')");

            migrationBuilder.AddCheckConstraint(
                name: "ck_guest_invites_permissions",
                schema: "identity",
                table: "guest_invites",
                sql: "cardinality(permissions) > 0 AND permissions <@ ARRAY['module:tv', 'tv:control', 'tv:power', 'tv:launch', 'tv:edit-shortcuts', 'tv:history', 'module:training', 'module:shopping', 'module:pc']::text[]");
        }
    }
}
