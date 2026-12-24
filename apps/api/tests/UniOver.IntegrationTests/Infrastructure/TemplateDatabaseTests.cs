using Microsoft.EntityFrameworkCore;
using Npgsql;
using UniOver.BuildingBlocks.Persistence;
using UniOver.IntegrationTests.Devices.Pairing;
using UniOver.IntegrationTests.Identity;
using UniOver.IntegrationTests.Training;
using UniOver.IntegrationTests.Tv;

namespace UniOver.IntegrationTests.Infrastructure;

/// <summary>Um banco copiado do modelo migrado vale o mesmo que um migrado do zero, e cada teste continua com o seu.</summary>
[Collection(PostgresGroup.Name)]
public sealed class TemplateDatabaseTests(PostgresFixture postgres)
{
    private const string ProbeMigration = "probe-of-another-test";

    private static readonly Func<string, DbContext>[] AllModules =
    [
        IdentityApp.CreateContext, DevicesApp.CreateContext, TvApp.CreateContext,
        TrainingApp.CreateShoppingContext, TrainingApp.CreateContext,
    ];

    [Fact]
    public Task ARowWrittenByOneTestIsNotSeenByTheNext_FirstProbe() => ProbeAsync();

    [Fact]
    public Task ARowWrittenByOneTestIsNotSeenByTheNext_SecondProbe() => ProbeAsync();

    [Fact]
    public async Task ACopiedDatabaseGivesTheRuntimeRoleTheSameGrantsAsAMigratedOne()
    {
        var migrated = await postgres.CreateDatabaseAsync();
        foreach (var module in AllModules)
        {
            await using var context = module(migrated.OwnerConnection);
            await context.Database.MigrateAsync(TestContext.Current.CancellationToken);
        }

        // O primeiro pedido pode montar o modelo; o segundo é sempre uma cópia.
        await postgres.CreateMigratedDatabaseAsync(AllModules);
        var copied = await postgres.CreateMigratedDatabaseAsync(AllModules);

        var expected = await SnapshotAsync(migrated);
        var actual = await SnapshotAsync(copied);

        Assert.Contains(expected, line => line.StartsWith("grant|", StringComparison.Ordinal));
        Assert.Contains(expected, line => line.StartsWith("default|", StringComparison.Ordinal));
        Assert.Contains("connect|true|false", expected);
        Assert.Equal(expected, actual);
    }

    private async Task ProbeAsync()
    {
        var database = await postgres.CreateMigratedDatabaseAsync(IdentityApp.CreateContext);
        await using var connection = new NpgsqlConnection(database.OwnerConnection);
        await connection.OpenAsync(TestContext.Current.CancellationToken);

        var table = $"identity.{ModuleDatabase.MigrationsHistoryTable}";
        await using (var count = new NpgsqlCommand($"SELECT count(*) FROM {table} WHERE migration_id = @id", connection))
        {
            count.Parameters.AddWithValue("id", ProbeMigration);
            Assert.Equal(0L, await count.ExecuteScalarAsync(TestContext.Current.CancellationToken));
        }

        await using var insert = new NpgsqlCommand(
            $"INSERT INTO {table} (migration_id, product_version) VALUES (@id, 'probe')", connection);
        insert.Parameters.AddWithValue("id", ProbeMigration);
        await insert.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
    }

    // Permissões de tabela do papel runtime, privilégios padrão, dono de cada tabela, uso dos schemas e conexão ao banco
    // (o papel runtime conecta, o PUBLIC não), em linhas ordenadas e sem o nome dos papéis (que muda por execução).
    private static async Task<List<string>> SnapshotAsync(TestDatabase database)
    {
        const string sql = """
            SELECT 'grant|' || table_schema || '.' || table_name || '|' || privilege_type
              FROM information_schema.role_table_grants WHERE grantee = @runtime
            UNION ALL
            SELECT 'default|' || coalesce(n.nspname, '') || '|' || d.defaclobjtype::text || '|'
                   || replace(replace(d.defaclacl::text, @runtime, 'RUNTIME'), @owner, 'OWNER')
              FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
            UNION ALL
            SELECT 'owner|' || schemaname || '.' || tablename || '|' || (tableowner = @owner)
              FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
            UNION ALL
            SELECT 'schema|' || nspname || '|' || has_schema_privilege(@runtime, oid, 'USAGE')
              FROM pg_namespace WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'
            UNION ALL
            SELECT 'connect|' || has_database_privilege(@runtime, current_database(), 'CONNECT') || '|'
                   || coalesce((SELECT bool_or(a.grantee = 0) FROM aclexplode(datacl) a), true)
              FROM pg_database WHERE datname = current_database()
            ORDER BY 1
            """;

        await using var connection = new NpgsqlConnection(database.OwnerConnection);
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        await using var command = new NpgsqlCommand(sql, connection);
        command.Parameters.AddWithValue("runtime", PostgresFixture.RuntimeRole);
        command.Parameters.AddWithValue("owner", PostgresFixture.OwnerRole);

        var lines = new List<string>();
        await using var reader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
        while (await reader.ReadAsync(TestContext.Current.CancellationToken))
        {
            lines.Add(reader.GetString(0));
        }

        return lines;
    }
}
