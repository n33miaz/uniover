using System;
using Microsoft.EntityFrameworkCore.Migrations;
using UniOver.BuildingBlocks.Persistence;

#nullable disable

namespace UniOver.Modules.Climate.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddTokenKey : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "token_key",
                schema: "climate",
                columns: table => new
                {
                    id = table.Column<short>(type: "smallint", nullable: false),
                    salt = table.Column<byte[]>(type: "bytea", nullable: true),
                    wrapped_key = table.Column<byte[]>(type: "bytea", nullable: true),
                    wrapping_key_id = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    configured_check = table.Column<byte[]>(type: "bytea", nullable: true),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_token_key", x => x.id);
                    table.CheckConstraint("ck_token_key_single", "id = 1");
                });

            migrationBuilder.Sql(RuntimeRoleGrants.Sql("climate"));
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "token_key",
                schema: "climate");
        }
    }
}
