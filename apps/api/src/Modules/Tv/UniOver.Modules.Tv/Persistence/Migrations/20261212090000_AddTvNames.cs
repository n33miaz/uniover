using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

[DbContext(typeof(TvDbContext))]
[Migration("20261212090000_AddTvNames")]
public partial class AddTvNames : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            ALTER TABLE tv.tvs
                ADD COLUMN nickname varchar(60),
                ADD COLUMN brand varchar(40),
                ADD COLUMN model varchar(80),
                ADD COLUMN standard_name varchar(60) NOT NULL DEFAULT 'TV';
            -- Current names become nicknames; the default name was never chosen by anyone.
            UPDATE tv.tvs SET nickname = NULLIF(name, 'TV');

            -- Module databases can be migrated independently. The kind the current agent declared wins over
            -- shortcuts, which may still be those of a former TV.
            DO $$
            BEGIN
                IF to_regclass('devices.agent_presence_snapshots') IS NOT NULL THEN
                    UPDATE tv.tvs t SET brand = 'Samsung'
                    FROM devices.agents a JOIN devices.agent_presence_snapshots s ON s.agent_id = a.id
                    WHERE a.slug = t.agent_slug AND s.tv_kind = 'samsung';
                    UPDATE tv.tvs t SET brand = 'Samsung'
                    WHERE brand IS NULL AND EXISTS
                        (SELECT FROM tv.shortcuts s WHERE s.tv_id = t.id AND s.package LIKE 'samsung.app.%')
                        AND NOT EXISTS
                        (SELECT FROM tv.shortcuts s WHERE s.tv_id = t.id AND s.package NOT LIKE 'samsung.app.%')
                        AND NOT EXISTS
                        (SELECT FROM devices.agents a JOIN devices.agent_presence_snapshots s ON s.agent_id = a.id
                         WHERE a.slug = t.agent_slug AND s.tv_kind IS NOT NULL);
                ELSE
                    UPDATE tv.tvs t SET brand = 'Samsung'
                    WHERE brand IS NULL AND EXISTS
                        (SELECT FROM tv.shortcuts s WHERE s.tv_id = t.id AND s.package LIKE 'samsung.app.%')
                        AND NOT EXISTS
                        (SELECT FROM tv.shortcuts s WHERE s.tv_id = t.id AND s.package NOT LIKE 'samsung.app.%');
                END IF;
            END $$;
            WITH ranked AS (
                SELECT id, brand, row_number() OVER (PARTITION BY brand ORDER BY created_at, id) AS n
                FROM tv.tvs WHERE brand IS NOT NULL
            )
            UPDATE tv.tvs t SET standard_name = CASE WHEN n = 1 THEN ranked.brand ELSE ranked.brand || ' ' || n END
            FROM ranked WHERE t.id = ranked.id;
            UPDATE tv.tvs SET name = COALESCE(nickname, standard_name);
            CREATE UNIQUE INDEX ix_tvs_standard_name ON tv.tvs (standard_name) WHERE brand IS NOT NULL;
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DROP INDEX IF EXISTS tv.ix_tvs_standard_name;
            -- Only a chosen nickname survives as a stored name; the brand name was never chosen by anyone.
            UPDATE tv.tvs SET name = COALESCE(nickname, 'TV');
            ALTER TABLE tv.tvs DROP COLUMN nickname, DROP COLUMN brand, DROP COLUMN model, DROP COLUMN standard_name;
            """);
    }
}
