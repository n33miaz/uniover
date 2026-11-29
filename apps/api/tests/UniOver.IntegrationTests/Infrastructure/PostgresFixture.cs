using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using Npgsql;
using Testcontainers.PostgreSql;

namespace UniOver.IntegrationTests.Infrastructure;

/// <summary>Conexões de um banco de teste isolado: uma do papel dono (DDL) e uma do papel runtime (só DML).</summary>
public sealed record TestDatabase(string Name, string OwnerConnection, string RuntimeConnection);

/// <summary>
/// Um container <c>postgres:18</c> (a mesma major do Neon) por coleção de testes. No start cria os dois papéis
/// reais do projeto; cada teste pede o seu banco isolado com <see cref="CreateDatabaseAsync"/>.
/// </summary>
public sealed class PostgresFixture : IAsyncLifetime
{
    public const string OwnerRole = "uniover_owner";
    public const string RuntimeRole = "uniover_app";

    // O padrão do Postgres (100) é pouco para uma coleção inteira num container só: cada banco de teste tem os seus
    // pools do Npgsql, e conexão ociosa fica retida por 5 minutos. Sem folga, as últimas classes de uma execução longa
    // morrem com "remaining connection slots are reserved" (53300) mesmo sem nenhum vazamento novo.
    private const int MaxConnections = 400;

    private readonly PostgreSqlContainer _container = new PostgreSqlBuilder("postgres:18")
        .WithCommand("-c", $"max_connections={MaxConnections}")
        // Rótulo para uma limpeza externa achar containers órfãos quando o processo de teste morre sem o Dispose.
        .WithLabel("uniover.tests", "1")
        // O /dev/shm padrão do container (64 MB) acaba quando consultas paralelas simultâneas pedem memória compartilhada
        // (53100 "could not resize shared memory segment"): os testes de concorrência derrubavam as classes seguintes.
        .WithCreateParameterModifier(parameters => parameters.HostConfig!.ShmSize = 512L * 1024 * 1024)
        .Build();

    // Senhas descartáveis do container de teste, geradas a cada execução.
    private readonly string _ownerPassword = Guid.NewGuid().ToString("N");
    private readonly string _runtimePassword = Guid.NewGuid().ToString("N");

    public async ValueTask InitializeAsync()
    {
        await _container.StartAsync();

        await using var admin = new NpgsqlConnection(_container.GetConnectionString());
        await admin.OpenAsync();

        // Se o container ignorar o parâmetro, é melhor falhar aqui do que no meio da coleção, minutos depois.
        await using (var show = new NpgsqlCommand("SHOW max_connections", admin))
        {
            var effective = Convert.ToInt32(await show.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
            if (effective != MaxConnections)
            {
                throw new InvalidOperationException(
                    $"O Postgres de teste subiu com max_connections={effective}; o esperado era {MaxConnections}.");
            }
        }

        await ExecuteAsync(admin, $"CREATE ROLE {OwnerRole} LOGIN PASSWORD '{_ownerPassword}'");
        await ExecuteAsync(admin, $"CREATE ROLE {RuntimeRole} LOGIN PASSWORD '{_runtimePassword}'");
    }

    // Bancos criados e ainda não apagados, com o teste que os pediu (null quando criados fora de um teste, por exemplo
    // por um fixture de classe: esses só saem no fim da coleção). A coleção roda em fila, então sem concorrência de
    // testes; o lock só protege a lista.
    private readonly List<(string Name, string? TestId)> _created = [];
    private readonly object _createdLock = new();

    public async ValueTask DisposeAsync()
    {
        try
        {
            await DropDatabasesAsync(_ => true);
        }
        finally
        {
            await _container.DisposeAsync();
        }
    }

    /// <summary>Diz se o banco ainda existe no servidor (consulta a <c>pg_database</c>).</summary>
    public async Task<bool> DatabaseExistsAsync(string name)
    {
        await using var admin = new NpgsqlConnection(_container.GetConnectionString());
        await admin.OpenAsync();
        await using var command = new NpgsqlCommand("SELECT count(*) FROM pg_database WHERE datname = @name", admin);
        command.Parameters.AddWithValue("name", name);
        return Convert.ToInt32(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture) > 0;
    }

    // Apaga os bancos escolhidos. Os pools do Npgsql são fechados antes e o DROP usa FORCE, então uma conexão ociosa
    // que sobrou não impede a remoção. Falha ao apagar não pode derrubar o teste: o container é descartável.
    private async Task DropDatabasesAsync(Func<string?, bool> shouldDrop)
    {
        List<string> names;
        lock (_createdLock)
        {
            names = _created.Where(c => shouldDrop(c.TestId)).Select(c => c.Name).ToList();
            _created.RemoveAll(c => names.Contains(c.Name));
        }

        if (names.Count == 0)
        {
            return;
        }

        NpgsqlConnection.ClearAllPools();
        try
        {
            await using var admin = new NpgsqlConnection(_container.GetConnectionString());
            await admin.OpenAsync();
            foreach (var name in names)
            {
                await ExecuteAsync(admin, $"DROP DATABASE IF EXISTS {name} WITH (FORCE)");
            }
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            // Só perde espaço em disco até o container ser removido.
        }
    }

    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities",
        Justification = "Nome do banco gerado a partir de um GUID e senhas geradas aqui; container descartável de teste.")]
    public async Task<TestDatabase> CreateDatabaseAsync()
    {
        // Os testes da coleção rodam em fila: ao pedir um banco novo, o do teste anterior já acabou e os pools dele (um
        // por string de conexão) só seguram conexões ociosas. Fechá-los aqui vale também para as classes que não fecham
        // os próprios (guardas, outbox, idempotência, persistência da borda), sem depender de cada uma lembrar.
        // Os bancos dos testes anteriores já acabaram: apaga-os agora, para o disco do container não crescer com a
        // quantidade de testes. Os do teste atual (ele pode pedir mais de um) ficam até o próximo teste.
        var currentTest = TestContext.Current.Test?.UniqueID;
        await DropDatabasesAsync(testId => testId is not null && testId != currentTest);
        NpgsqlConnection.ClearAllPools();

        var name = "t" + Guid.NewGuid().ToString("N");

        await using var admin = new NpgsqlConnection(_container.GetConnectionString());
        await admin.OpenAsync();
        await ExecuteAsync(admin, $"CREATE DATABASE {name} OWNER {OwnerRole}");
        await ExecuteAsync(admin, $"REVOKE ALL ON DATABASE {name} FROM PUBLIC");
        await ExecuteAsync(admin, $"GRANT CONNECT ON DATABASE {name} TO {RuntimeRole}");
        lock (_createdLock)
        {
            _created.Add((name, currentTest));
        }

        return new TestDatabase(
            name,
            ConnectionFor(name, OwnerRole, _ownerPassword),
            ConnectionFor(name, RuntimeRole, _runtimePassword));
    }

    private string ConnectionFor(string database, string user, string password) =>
        new NpgsqlConnectionStringBuilder(_container.GetConnectionString())
        {
            Database = database,
            Username = user,
            Password = password,
        }.ConnectionString;

    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities",
        Justification = "Só recebe SQL montado neste arquivo, com valores gerados.")]
    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }
}

[CollectionDefinition(Name)]
public sealed class PostgresGroup : ICollectionFixture<PostgresFixture>
{
    public const string Name = "postgres";
}
