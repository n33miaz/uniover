using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Net;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Testcontainers.PostgreSql;
using UniOver.BuildingBlocks.Persistence;

namespace UniOver.IntegrationTests.Infrastructure;

/// <summary>Conexões de um banco de teste isolado: uma do papel dono (DDL) e uma do papel runtime (só DML).</summary>
public sealed record TestDatabase(string Name, string OwnerConnection, string RuntimeConnection);

/// <summary>
/// Um container <c>postgres:18</c> (a mesma major do Neon) por coleção de testes. No start cria os dois papéis
/// reais do projeto; cada teste pede o seu banco isolado com <see cref="CreateDatabaseAsync"/>.
/// <para>Sem Docker: com <see cref="ExternalServerVariable"/> preenchida (string de conexão de um superusuário de um
/// PostgreSQL 18 em loopback, subido com <c>max_connections=400</c>), nenhum container é criado. Os papéis ganham um
/// sufixo por processo, e a fixture apaga só os bancos e papéis que criou.</para>
/// </summary>
public sealed class PostgresFixture : IAsyncLifetime
{
    public const string ExternalServerVariable = "UNIOVER_TEST_POSTGRES";

    // Num servidor externo os papéis são do servidor inteiro: o sufixo evita colisão entre execuções simultâneas e
    // com papéis que já existiam nele. Precisa vir antes dos nomes (ordem de inicialização dos estáticos).
    private static readonly string _roleSuffix =
        string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable(ExternalServerVariable))
            ? string.Empty
            : "_" + Guid.NewGuid().ToString("N")[..12];

    public static readonly string OwnerRole = "uniover_owner" + _roleSuffix;
    public static readonly string RuntimeRole = RuntimeRoleGrants.DefaultRole + _roleSuffix;

    // O padrão do Postgres (100) é pouco para uma coleção inteira num container só: cada banco de teste tem os seus
    // pools do Npgsql, e conexão ociosa fica retida por 5 minutos. Sem folga, as últimas classes de uma execução longa
    // morrem com "remaining connection slots are reserved" (53300) mesmo sem nenhum vazamento novo.
    private const int MaxConnections = 400;

    // Só um dos dois existe: o servidor externo já em execução ou o container desta fixture.
    private readonly string? _externalServer;
    private readonly PostgreSqlContainer? _container;

    // Senhas descartáveis dos papéis de teste, geradas a cada execução. No servidor externo as fixtures do processo
    // dividem os mesmos papéis, então dividem também as senhas.
    private static readonly string _processOwnerPassword = Guid.NewGuid().ToString("N");
    private static readonly string _processRuntimePassword = Guid.NewGuid().ToString("N");
    private readonly string _ownerPassword;
    private readonly string _runtimePassword;

    // Quantas fixtures do processo usam os papéis do servidor externo: a primeira cria, a última apaga.
    private static readonly SemaphoreSlim _externalRolesLock = new(1, 1);
    private static int _externalRoleUsers;
    private static string? _previousRuntimeRole;
    private bool _usesExternalRoles;

    public PostgresFixture()
    {
        _externalServer = ExternalServer(Environment.GetEnvironmentVariable(ExternalServerVariable));
        if (_externalServer is not null)
        {
            _ownerPassword = _processOwnerPassword;
            _runtimePassword = _processRuntimePassword;
            return;
        }

        _ownerPassword = Guid.NewGuid().ToString("N");
        _runtimePassword = Guid.NewGuid().ToString("N");
        _container = new PostgreSqlBuilder("postgres:18")
            .WithCommand("-c", $"max_connections={MaxConnections}")
            // Rótulo para uma limpeza externa achar containers órfãos quando o processo de teste morre sem o Dispose.
            .WithLabel("uniover.tests", "1")
            // O /dev/shm padrão do container (64 MB) acaba quando consultas paralelas simultâneas pedem memória compartilhada
            // (53100 "could not resize shared memory segment"): os testes de concorrência derrubavam as classes seguintes.
            .WithCreateParameterModifier(parameters => parameters.HostConfig!.ShmSize = 512L * 1024 * 1024)
            .Build();
    }

    private string AdminConnection => _externalServer ?? _container!.GetConnectionString();

    /// <summary>
    /// A string de conexão do servidor externo, ou null (variável ausente ou vazia) para usar um container. Recusa host
    /// que não seja de loopback, para ninguém apontar os testes para um banco de verdade por engano.
    /// </summary>
    public static string? ExternalServer(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var host = new NpgsqlConnectionStringBuilder(value).Host;
        var loopback = string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)
            || (IPAddress.TryParse(host, out var address) && IPAddress.IsLoopback(address));
        if (!loopback)
        {
            throw new InvalidOperationException(
                $"{ExternalServerVariable} só aceita um servidor local (Host=localhost, 127.0.0.1 ou ::1, com a porta "
                + $"em Port=); o host informado foi '{host}'.");
        }

        return value;
    }

    public async ValueTask InitializeAsync()
    {
        if (_container is not null)
        {
            await _container.StartAsync();
        }

        await using var admin = new NpgsqlConnection(AdminConnection);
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

        if (_externalServer is null)
        {
            await CreateRolesAsync(admin);
            return;
        }

        await _externalRolesLock.WaitAsync();
        try
        {
            if (_externalRoleUsers == 0)
            {
                await CreateRolesAsync(admin);

                // As migrations leem o papel runtime do ambiente ao serem aplicadas.
                _previousRuntimeRole = Environment.GetEnvironmentVariable(RuntimeRoleGrants.RoleVariable);
                Environment.SetEnvironmentVariable(RuntimeRoleGrants.RoleVariable, RuntimeRole);
            }

            _externalRoleUsers++;
            _usesExternalRoles = true;
        }
        finally
        {
            _externalRolesLock.Release();
        }
    }

    private async Task CreateRolesAsync(NpgsqlConnection admin)
    {
        await ExecuteAsync(admin, $"CREATE ROLE {OwnerRole} LOGIN PASSWORD '{_ownerPassword}'");
        await ExecuteAsync(admin, $"CREATE ROLE {RuntimeRole} LOGIN PASSWORD '{_runtimePassword}'");
    }

    private async Task ReleaseExternalRolesAsync()
    {
        if (!_usesExternalRoles)
        {
            return;
        }

        await _externalRolesLock.WaitAsync();
        try
        {
            _usesExternalRoles = false;
            if (--_externalRoleUsers > 0)
            {
                return;
            }

            Environment.SetEnvironmentVariable(RuntimeRoleGrants.RoleVariable, _previousRuntimeRole);
            NpgsqlConnection.ClearAllPools();
            await using var admin = new NpgsqlConnection(AdminConnection);
            await admin.OpenAsync();
            await ExecuteAsync(admin, $"DROP ROLE IF EXISTS {OwnerRole}");
            await ExecuteAsync(admin, $"DROP ROLE IF EXISTS {RuntimeRole}");
        }
        finally
        {
            _externalRolesLock.Release();
        }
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
            await DropTemplatesAsync();
            await ReleaseExternalRolesAsync();
        }
        finally
        {
            if (_container is not null)
            {
                await _container.DisposeAsync();
            }
        }
    }

    /// <summary>Diz se o banco ainda existe no servidor (consulta a <c>pg_database</c>).</summary>
    public async Task<bool> DatabaseExistsAsync(string name)
    {
        await using var admin = new NpgsqlConnection(AdminConnection);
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
            await using var admin = new NpgsqlConnection(AdminConnection);
            await admin.OpenAsync();
            foreach (var name in names)
            {
                await ExecuteAsync(admin, $"DROP DATABASE IF EXISTS {name} WITH (FORCE)");
            }
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            // Num container só perde espaço em disco até ele ser removido; num servidor externo o banco fica para trás.
        }
    }

    public Task<TestDatabase> CreateDatabaseAsync() => CreateDatabaseAsync(template: null);

    // Modelos desta fixture, um por conjunto de módulos (na ordem de migração), com o nome do banco modelo. Nomes
    // gerados por GUID: duas fixtures no mesmo servidor nunca dividem nem apagam o modelo da outra.
    private readonly Dictionary<string, string> _templates = [];

    // Todos os bancos modelo criados, prontos ou não (uma migration que falhou deixa o seu): saem no fim da fixture.
    private readonly List<string> _templateDatabases = [];
    private readonly SemaphoreSlim _templatesLock = new(1, 1);

    /// <summary>
    /// Um banco isolado e novo, já com as migrations dos módulos aplicadas, na ordem dada, pelo papel dono. Na primeira
    /// vez de cada conjunto as migrations rodam de verdade, de um banco vazio, num banco modelo desta fixture; os
    /// pedidos seguintes copiam o modelo (<c>CREATE DATABASE ... TEMPLATE</c>), que sai igual e custa bem menos.
    /// Quem confere as próprias migrations (uma migration específica, um banco vazio) usa
    /// <see cref="CreateDatabaseAsync()"/> e migra por conta própria.
    /// </summary>
    public async Task<TestDatabase> CreateMigratedDatabaseAsync(params Func<string, DbContext>[] modules)
    {
        ArgumentNullException.ThrowIfNull(modules);
        var cancellation = TestContext.Current.CancellationToken;
        var key = string.Join('+', modules.Select(module =>
        {
            // Montar o contexto não abre conexão: só serve para saber o tipo, que identifica o módulo.
            using var context = module("Host=localhost");
            return context.GetType().FullName;
        }));

        string? template;
        await _templatesLock.WaitAsync(cancellation);
        try
        {
            if (!_templates.TryGetValue(key, out template))
            {
                var source = "m" + Guid.NewGuid().ToString("N");
                await using (var admin = new NpgsqlConnection(AdminConnection))
                {
                    await admin.OpenAsync(cancellation);
                    await ExecuteAsync(admin, $"CREATE DATABASE {source} OWNER {OwnerRole}");
                }

                _templateDatabases.Add(source);
                var owner = ConnectionFor(source, OwnerRole, _ownerPassword);
                foreach (var module in modules)
                {
                    // Sem cache de falha: cada teste roda as migrations de novo e mostra o erro original delas.
                    await using var context = module(owner);
                    await context.Database.MigrateAsync(cancellation);
                }

                // O Postgres recusa copiar um banco com conexão aberta: fecha os pools antes da primeira cópia.
                NpgsqlConnection.ClearAllPools();
                _templates[key] = source;
                template = source;
            }
        }
        finally
        {
            _templatesLock.Release();
        }

        return await CreateDatabaseAsync(template);
    }

    private async Task DropTemplatesAsync()
    {
        List<string> names;
        await _templatesLock.WaitAsync();
        try
        {
            names = [.. _templateDatabases];
            _templateDatabases.Clear();
            _templates.Clear();
        }
        finally
        {
            _templatesLock.Release();
        }

        if (names.Count == 0)
        {
            return;
        }

        NpgsqlConnection.ClearAllPools();
        try
        {
            await using var admin = new NpgsqlConnection(AdminConnection);
            await admin.OpenAsync();
            foreach (var name in names)
            {
                await ExecuteAsync(admin, $"DROP DATABASE IF EXISTS {name} WITH (FORCE)");
            }
        }
        catch (Exception ex) when (ex is NpgsqlException or InvalidOperationException)
        {
            // Como em DropDatabasesAsync: falha ao apagar não derruba a coleção.
        }
    }

    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities",
        Justification = "Nome do banco gerado a partir de um GUID e senhas geradas aqui; servidor de teste.")]
    private async Task<TestDatabase> CreateDatabaseAsync(string? template)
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

        await using var admin = new NpgsqlConnection(AdminConnection);
        await admin.OpenAsync();
        await ExecuteAsync(
            admin,
            template is null ? $"CREATE DATABASE {name} OWNER {OwnerRole}" : $"CREATE DATABASE {name} TEMPLATE {template} OWNER {OwnerRole}");

        // A cópia não leva as permissões do próprio banco (datacl): valem para cada banco, copiado ou não.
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
        new NpgsqlConnectionStringBuilder(AdminConnection)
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
