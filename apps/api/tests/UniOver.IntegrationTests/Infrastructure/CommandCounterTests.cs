using System.Net;
using AwesomeAssertions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Training;
using UniOver.Modules.Training.Persistence;

namespace UniOver.IntegrationTests.Infrastructure;

/// <summary>O contador mede só a ação que recebeu, com o host inteiro (e os serviços de fundo dele) de pé.</summary>
[Collection(PostgresGroup.Name)]
public sealed class CommandCounterTests(PostgresFixture postgres)
{
    private const string First = "SELECT 'primeiro'";
    private const string Second = "SELECT 'segundo'";
    private const string Background = "SELECT 'fundo'";
    private const string TwoCommandsUrl = "/api/test/two-commands";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly CommandCounter _counter = new();

    private Task<TrainingApp> StartAsync() => TrainingApp.StartAsync(postgres, new TrainingAppOptions
    {
        ConfigureServices = services =>
        {
            _counter.Watch(services);
            services.AddSingleton<IStartupFilter, TwoCommandsFilter>();
        },
    });

    private static async Task SendAsync(IServiceProvider services, params string[] commands)
    {
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<TrainingDbContext>();
        foreach (var command in commands)
        {
            await db.Database.ExecuteSqlRawAsync(command, Ct);
        }
    }

    [Fact]
    public async Task ACommandOfATaskStartedBeforeTheMeasure_IsNotCounted()
    {
        await using var app = await StartAsync();
        var measuring = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var background = Task.Run(async () =>
        {
            await measuring.Task;
            await SendAsync(app.Services, Background);
        }, Ct);

        // A medida só termina depois do comando da outra tarefa: a sobreposição é certa.
        var commands = await _counter.DuringAsync(async () =>
        {
            measuring.SetResult();
            await background;
            await SendAsync(app.Services, First);
        });

        commands.Should().Equal(First);
    }

    [Fact]
    public async Task TwoCommandsOfTheAction_AreCountedAsTwo()
    {
        await using var app = await StartAsync();

        var commands = await _counter.DuringAsync(() => SendAsync(app.Services, First, Second));

        commands.Should().Equal(First, Second);
    }

    [Fact]
    public async Task TwoCommandsOfARequest_AreCountedAsTwo()
    {
        await using var app = await StartAsync();

        var commands = await _counter.DuringAsync(async () =>
        {
            using var response = await app.Client.GetAsync(TwoCommandsUrl, Ct);
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        });

        commands.Should().Equal(First, Second);
    }

    [Fact]
    public async Task ACommandOfATaskTheActionStartsAndAwaits_IsCounted()
    {
        await using var app = await StartAsync();

        var commands = await _counter.DuringAsync(() => Task.Run(() => SendAsync(app.Services, First), Ct));

        commands.Should().Equal(First);
    }

    /// <summary>Uma rota que manda dois comandos conhecidos ao banco.</summary>
    private sealed class TwoCommandsFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Map(TwoCommandsUrl, route => route.Run(context => SendAsync(context.RequestServices, First, Second)));
            next(app);
        };
    }
}
