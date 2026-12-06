using System.Data.Common;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using UniOver.BuildingBlocks.Persistence;
using UniOver.Modules.Devices.Contracts.PcControl;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Persistence;
using Xunit;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>Os limites da limpeza dos avisos de uso do canal direto da TV: entradas inválidas, o corte, o registro no serviço de retenção e o que vai ao banco.</summary>
public sealed class TvDirectUsedRetentionEdgeTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 6, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static DevicesDbContext NewDb(params IInterceptor[] interceptors) =>
        new(new DbContextOptionsBuilder<DevicesDbContext>()
            .UseNpgsql("Host=modelo.invalid;Database=modelo").AddInterceptors([.. interceptors, new NoConnection()]).Options);

    // ---- constantes ----

    [Fact]
    public void TheJobNameIsStable_BecauseTheServiceReportsItAndTheOperatorsFilterOnIt() =>
        TvDirectUsedRetention.JobName.Should().Be("devices_tv_direct_used");

    [Fact]
    public void TheRetentionIsTheContractDaysAsATimeSpan()
    {
        TvDirectUsed.RetentionDays.Should().BePositive();
        TvDirectUsedRetention.Retention.Should().Be(TimeSpan.FromDays(TvDirectUsed.RetentionDays));
        TvDirectUsedRetention.Retention.Should().Be(TimeSpan.FromDays(30));
    }

    // ---- entradas nulas ----

    [Fact]
    public async Task ANullContext_IsRefused_BeforeAnythingElse()
    {
        var act = () => TvDirectUsedRetention.PurgeExpiredAsync(null!, TimeProvider.System, Ct);
        (await act.Should().ThrowAsync<ArgumentNullException>()).Which.ParamName.Should().Be("db");
    }

    [Fact]
    public async Task ANullClock_IsRefused_WithoutTouchingTheDatabase()
    {
        var spy = new SqlSpy();
        using var db = NewDb(spy);

        var act = () => TvDirectUsedRetention.PurgeExpiredAsync(db, null!, Ct);

        (await act.Should().ThrowAsync<ArgumentNullException>()).Which.ParamName.Should().Be("time");
        spy.Commands.Should().BeEmpty();
    }

    [Fact]
    public void ANullServiceCollection_IsRefused()
    {
        var act = () => TvDirectUsedRetention.AddTvDirectUsedRetention(null!);
        act.Should().Throw<ArgumentNullException>().Which.ParamName.Should().Be("services");
    }

    // ---- o que vai ao banco ----

    [Fact]
    public async Task ThePurge_RunsTwoDeletes_OutboxFirst_ThenTheDeadLetters_AndSumsTheRows()
    {
        var spy = new SqlSpy(3, 4);
        using var db = NewDb(spy);

        var removed = await TvDirectUsedRetention.PurgeExpiredAsync(db, new FixedClock(Now), Ct);

        removed.Should().Be(7);
        spy.Commands.Should().HaveCount(2);
        spy.Commands[0].Should().StartWith("DELETE FROM").And.Contain("outbox_messages").And.Contain("processed_at IS NOT NULL");
        spy.Commands[1].Should().StartWith("DELETE FROM").And.Contain("dead_letters");
        spy.Commands[1].Should().NotContain("processed_at");
    }

    [Fact]
    public async Task ThePurge_SumsTheTwoDeletes_AsLong_WithoutIntOverflow()
    {
        var spy = new SqlSpy(int.MaxValue, int.MaxValue);
        using var db = NewDb(spy);

        var removed = await TvDirectUsedRetention.PurgeExpiredAsync(db, new FixedClock(Now), Ct);

        removed.Should().Be(4_294_967_294L);
    }

    [Fact]
    public async Task NothingExpired_ReturnsZero()
    {
        var spy = new SqlSpy(0, 0);
        using var db = NewDb(spy);

        (await TvDirectUsedRetention.PurgeExpiredAsync(db, new FixedClock(Now), Ct)).Should().Be(0);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(-1)]
    public async Task TheCutoff_IsNowMinusTheRetention_AtTheSecond_ForBothDeletes(int clockSkewSeconds)
    {
        var now = Now.AddSeconds(clockSkewSeconds);
        var spy = new SqlSpy(0, 0);
        using var db = NewDb(spy);

        await TvDirectUsedRetention.PurgeExpiredAsync(db, new FixedClock(now), Ct);

        var expected = now - TvDirectUsedRetention.Retention;
        spy.Floors.Should().HaveCount(2);
        spy.Floors.Should().OnlyContain(f => f == expected);
        spy.EventTypes.Should().OnlyContain(t => t == TvDirectUsed.EventType);
    }

    [Fact]
    public async Task TheCutoff_FollowsTheClockOnEveryRun()
    {
        var clock = new FixedClock(Now);
        var spy = new SqlSpy(0, 0, 0, 0);
        using var db = NewDb(spy);

        await TvDirectUsedRetention.PurgeExpiredAsync(db, clock, Ct);
        clock.Now = Now.AddDays(1);
        await TvDirectUsedRetention.PurgeExpiredAsync(db, clock, Ct);

        spy.Floors.Distinct().Should().HaveCount(2);
        spy.Floors[2].Should().Be(spy.Floors[0].AddDays(1));
    }

    [Fact]
    public async Task AFailingFirstDelete_PropagatesAndSkipsTheDeadLetters()
    {
        var spy = new SqlSpy { FailOn = 0 };
        using var db = NewDb(spy);

        var act = () => TvDirectUsedRetention.PurgeExpiredAsync(db, new FixedClock(Now), Ct);

        await act.Should().ThrowAsync<InvalidOperationException>();
        spy.Commands.Should().HaveCount(1);
    }

    [Fact]
    public async Task AFailingSecondDelete_PropagatesToo_SoTheServiceReportsTheError()
    {
        var spy = new SqlSpy(2) { FailOn = 1 };
        using var db = NewDb(spy);

        var act = () => TvDirectUsedRetention.PurgeExpiredAsync(db, new FixedClock(Now), Ct);

        await act.Should().ThrowAsync<InvalidOperationException>();
        spy.Commands.Should().HaveCount(2);
    }

    // ---- registro no serviço de retenção ----

    [Fact]
    public void TheRegistration_AddsOneNamedSingletonJob_AndReturnsTheSameCollection()
    {
        var services = new ServiceCollection();

        services.AddTvDirectUsedRetention().Should().BeSameAs(services);

        var jobs = services.BuildServiceProvider().GetServices<AuditPurgeJob>().ToList();
        jobs.Should().ContainSingle().Which.Name.Should().Be(TvDirectUsedRetention.JobName);
    }

    [Fact]
    public void RegisteringTwice_AddsTheJobTwice_BecauseTheRegistrationIsNotIdempotent()
    {
        var services = new ServiceCollection();

        services.AddTvDirectUsedRetention().AddTvDirectUsedRetention();

        services.BuildServiceProvider().GetServices<AuditPurgeJob>().Should().HaveCount(2);
    }

    [Fact]
    public async Task TheJob_WithoutTheContextRegistered_FailsLoudly_NotSilently()
    {
        var services = new ServiceCollection().AddSingleton<TimeProvider>(new FixedClock(Now));
        services.AddTvDirectUsedRetention();
        using var provider = services.BuildServiceProvider();
        var job = provider.GetRequiredService<AuditPurgeJob>();

        var act = () => job.RunAsync(provider, Ct);

        await act.Should().ThrowAsync<InvalidOperationException>();
    }

    [Fact]
    public async Task TheJob_WithoutTheClockRegistered_FailsLoudly_AndNeverQueries()
    {
        var spy = new SqlSpy(1, 1);
        var services = new ServiceCollection().AddScoped(_ => NewDb(spy));
        services.AddTvDirectUsedRetention();
        using var provider = services.BuildServiceProvider();
        var job = provider.GetRequiredService<AuditPurgeJob>();

        var act = () => job.RunAsync(provider, Ct);

        await act.Should().ThrowAsync<InvalidOperationException>();
        spy.Commands.Should().BeEmpty();
    }

    [Fact]
    public async Task TheJob_RunsThePurge_WithTheRegisteredContextAndClock()
    {
        var spy = new SqlSpy(5, 6);
        var services = new ServiceCollection()
            .AddSingleton<TimeProvider>(new FixedClock(Now))
            .AddScoped(_ => NewDb(spy));
        services.AddTvDirectUsedRetention();
        using var provider = services.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var job = provider.GetRequiredService<AuditPurgeJob>();

        (await job.RunAsync(scope.ServiceProvider, Ct)).Should().Be(11);

        spy.Floors.Should().OnlyContain(f => f == Now - TvDirectUsedRetention.Retention);
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = now;

        public override DateTimeOffset GetUtcNow() => Now;
    }

    /// <summary>Segura a conexão e o comando antes de sair ao banco: guarda o SQL e os parâmetros e devolve as linhas combinadas.</summary>
    private sealed class SqlSpy : DbCommandInterceptor
    {
        private readonly Queue<int> _rows;

        public SqlSpy(params int[] rows) => _rows = new Queue<int>(rows);

        public int? FailOn { get; set; }

        public List<string> Commands { get; } = [];

        public List<DateTimeOffset> Floors { get; } = [];

        public List<string> EventTypes { get; } = [];

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Commands.Count == FailOn)
            {
                Commands.Add(command.CommandText);
                throw new InvalidOperationException("falha combinada");
            }

            Commands.Add(command.CommandText);
            foreach (DbParameter p in command.Parameters)
            {
                switch (p.Value)
                {
                    case DateTimeOffset at:
                        Floors.Add(at);
                        break;
                    case string text:
                        EventTypes.Add(text);
                        break;
                }
            }

            return ValueTask.FromResult(InterceptionResult<int>.SuppressWithResult(_rows.Count > 0 ? _rows.Dequeue() : 0));
        }
    }

    private sealed class NoConnection : DbConnectionInterceptor
    {
        public override ValueTask<InterceptionResult> ConnectionOpeningAsync(
            DbConnection connection, ConnectionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default) =>
            ValueTask.FromResult(InterceptionResult.Suppress());

        public override InterceptionResult ConnectionOpening(DbConnection connection, ConnectionEventData eventData, InterceptionResult result) =>
            InterceptionResult.Suppress();
    }
}
