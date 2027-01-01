using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace UniOver.Modules.Tv.Persistence.Migrations;

/// <summary>
/// Adds a column, and brings back the apps that one empty list hid. Every app a list hides gets the time of that list, and any other list
/// leaves an app installed, so a TV with none installed and a single time was emptied at once. The owner changing the order also gives
/// one time to many apps, and the audit tells it. Anything else stays as it is until the next list that has the app.
/// </summary>
[DbContext(typeof(TvDbContext))]
[Migration("20270101190000_AddShortcutMissedAt")]
public partial class AddShortcutMissedAt : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.AddColumn<DateTimeOffset[]>(
            name: "missed_at", schema: "tv", table: "shortcuts", type: "timestamp with time zone[]", nullable: true);
        migrationBuilder.Sql(
            """
            UPDATE tv.shortcuts s SET installed = true
            FROM (
                SELECT tv_id, min(updated_at) AS hidden_at FROM tv.shortcuts
                GROUP BY tv_id
                HAVING NOT bool_or(installed) AND min(updated_at) = max(updated_at)
            ) emptied
            WHERE s.tv_id = emptied.tv_id
              AND NOT EXISTS (
                SELECT 1 FROM tv.command_audit a
                WHERE a.tv_id = emptied.tv_id AND a.command = 'tv.shortcuts.reorder' AND a.occurred_at = emptied.hidden_at);
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.DropColumn(name: "missed_at", schema: "tv", table: "shortcuts");
    }
}
