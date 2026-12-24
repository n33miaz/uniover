using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>
/// A TV may have no PC. Every row that exists keeps its values, and the previous version reads and writes the table as before.
/// The changes to <c>tvs</c> touch only the catalog, except for the index, built again over a handful of rows. It keeps its
/// name, by which a PC that is already taken is recognized.
/// </summary>
[DbContext(typeof(TvDbContext))]
[Migration("20261224100000_AddTvsWithoutPc")]
public partial class AddTvsWithoutPc : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            ALTER TABLE tv.tvs
                ALTER COLUMN agent_slug DROP NOT NULL,
                ADD COLUMN owner_id uuid,
                ADD COLUMN family varchar(20),
                ADD COLUMN device_hash varchar(64);
            DROP INDEX tv.ix_tvs_agent_slug;
            CREATE UNIQUE INDEX ix_tvs_agent_slug ON tv.tvs (agent_slug) WHERE agent_slug IS NOT NULL;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);

        // The previous shape has no place for a TV without a PC: with any registered, this stops here and changes nothing.
        migrationBuilder.Sql("""
            ALTER TABLE tv.tvs
                ALTER COLUMN agent_slug SET NOT NULL,
                DROP COLUMN device_hash,
                DROP COLUMN family,
                DROP COLUMN owner_id;
            DROP INDEX tv.ix_tvs_agent_slug;
            CREATE UNIQUE INDEX ix_tvs_agent_slug ON tv.tvs (agent_slug);
            """);
    }
}
