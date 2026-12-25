using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using UniOver.BuildingBlocks.Web;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Identity;
using UniOver.Modules.Identity.Contracts;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.UsageTime;
using UniOver.Modules.Identity.Persistence;
using UniOver.Modules.Identity.Security;
using UniOver.SharedKernel.Usage;

namespace UniOver.IntegrationTests.Identity.People;

/// <summary>What the gate does without a request: it ends what is open when the time ends, and leaves the database alone otherwise.</summary>
[Collection(PostgresGroup.Name)]
public sealed class UsageGateTests(PostgresFixture postgres)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class Heard : IUserAccessListener
    {
        public List<UserAccessChange> Changes { get; } = [];

        public Task ChangedAsync(UserAccessChange change, CancellationToken cancellationToken = default)
        {
            Changes.Add(change);
            return Task.CompletedTask;
        }
    }

    /// <summary>A module that says the person has not stopped since the start of the test.</summary>
    private sealed class Computer(DateTimeOffset start) : IUsageTimeSource
    {
        public int Reads { get; private set; }

        /// <summary>When set, every reading waits for the others, so that all of them reach the end of the time at the same instant.</summary>
        public Barrier? Together { get; set; }

        public string ModulePermission => AccessPermissions.PcModule;

        public async Task<IReadOnlyList<UsageStretch>> ReadAsync(
            Guid userId, DateTimeOffset since, DateTimeOffset until, CancellationToken cancellationToken)
        {
            Reads++;
            if (Together is { } together)
            {
                await Task.Factory.StartNew(
                    () => together.SignalAndWait(TimeSpan.FromSeconds(30), cancellationToken),
                    cancellationToken, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            }

            return [new UsageStretch(userId, start, until, 100_000, "PC")];
        }
    }

    private sealed record World(UsageGate Gate, FakeTimeProvider Time, Heard Heard, Computer Computer, Guid Person, TestDatabase Database, ServiceProvider Services)
        : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => Services.DisposeAsync();
    }

    private async Task<World> StartAsync(int? minutes, params HourRange[] hours)
    {
        var database = await postgres.CreateMigratedDatabaseAsync(IdentityApp.CreateContext);
        var time = new FakeTimeProvider(PeopleKit.Wednesday);
        var person = User.CreateGuest("bia@uniover.test", "Bia", "hash", time.GetUtcNow());
        await using (var db = IdentityApp.CreateContext(database.OwnerConnection))
        {
            db.Users.Add(person);
            db.UsageLimits.Add(UsageLimit.Create(
                person.Id, AccessPermissions.PcModule, [new DayUsageRule(DayOfWeek.Wednesday, minutes, hours)], person.Id, time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        var heard = new Heard();
        var computer = new Computer(time.GetUtcNow());
        var options = Options.Create(new IdentityModuleOptions());
        var services = new ServiceCollection()
            .AddLogging()
            .AddScoped(_ => IdentityApp.CreateContext(database.RuntimeConnection))
            .AddSingleton<IOptions<IdentityModuleOptions>>(options)
            .AddSingleton<IUsageTimeSource>(computer)
            .AddSingleton<IUserAccessListener>(heard)
            .AddScoped<UserAccessNotifier>()
            .AddScoped<UsageTimeReader>()
            .BuildServiceProvider();
        var gate = new UsageGate(services.GetRequiredService<IServiceScopeFactory>(), time, options, NullLogger<UsageGate>.Instance);
        return new World(gate, time, heard, computer, person.Id, database, services);
    }

    private static async Task<List<string?>> ClosedAsync(World world)
    {
        await using var db = IdentityApp.CreateContext(world.Database.OwnerConnection);
        return await db.LoginAudit.Where(a => a.Event == AuditEvents.UsageTimeClosed).Select(a => a.Detail).ToListAsync(Ct);
    }

    [Fact]
    public async Task WhenTheHoursEnd_WhatIsOpenEnds_Once_WithoutAnyRequest()
    {
        await using var world = await StartAsync(null, new HourRange(8 * 60, 16 * 60));
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).IsOpen.Should().BeTrue();

        world.Time.Advance(TimeSpan.FromMinutes(59));
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().BeEmpty();

        world.Time.Advance(TimeSpan.FromMinutes(1));
        world.Gate.UntilNext().Should().Be(TimeSpan.FromSeconds(1));
        await world.Gate.RunDueAsync(Ct);
        await world.Gate.RunDueAsync(Ct);
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).Reason.Should().Be(UsageClosed.Hours);
        await world.Gate.RunDueAsync(Ct);

        world.Heard.Changes.Should().Equal(
            new UserAccessChange(world.Person, UserAccessChangeKind.ModuleRemoved, Module: AccessPermissions.PcModule));
        (await ClosedAsync(world)).Should().Equal("module:pc|hours");
        world.Computer.Reads.Should().Be(0, "hours alone do not need the use");
    }

    [Fact]
    public async Task WhenTheMinutesEnd_WhatIsOpenEnds()
    {
        await using var world = await StartAsync(20);
        var open = await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);
        open.ClosesAt.Should().Be(world.Time.GetUtcNow().AddMinutes(20));

        world.Time.Advance(TimeSpan.FromMinutes(20));
        await world.Gate.RunDueAsync(Ct);

        world.Heard.Changes.Should().ContainSingle().Which.Module.Should().Be(AccessPermissions.PcModule);
        (await ClosedAsync(world)).Should().Equal("module:pc|minutes");
    }

    [Fact]
    public async Task ManyQuestionsAtTheEndOfTheTime_LeaveOneLineForEachDay_AndEndWhatIsOpenOnce()
    {
        const int Days = 8;
        const int Questions = 16;
        await using var world = await StartAsync(20);
        using var together = new Barrier(Questions);
        world.Time.Advance(TimeSpan.FromMinutes(20));
        for (var day = 1; day <= Days; day++)
        {
            world.Computer.Together = together;
            var verdicts = await Race.RunTogetherAsync(
                Questions, _ => world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct), Ct);
            world.Computer.Together = null;
            await world.Gate.RunDueAsync(Ct);

            verdicts.Should().OnlyContain(v => v.Reason == UsageClosed.Minutes);
            (await ClosedAsync(world)).Should().HaveCount(day);
            world.Heard.Changes.Should().HaveCount(day);

            // The same day of the next week: the limit is of one day of the week.
            world.Time.Advance(TimeSpan.FromDays(7));
        }
    }

    [Fact]
    public async Task TheAnswerIsKept_ButNeverPastTheInstantItChanges()
    {
        await using var world = await StartAsync(20);
        await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);
        world.Time.Advance(TimeSpan.FromSeconds(29));
        await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);
        world.Computer.Reads.Should().Be(1);

        world.Time.Advance(TimeSpan.FromMinutes(20) - TimeSpan.FromSeconds(39));
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).IsOpen.Should().BeTrue();
        world.Time.Advance(TimeSpan.FromSeconds(10));
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).IsOpen.Should().BeFalse("ten seconds later the minutes ended");
    }

    [Fact]
    public async Task WithNobodyUsingALimitedModule_TheWorkerDoesNotReadTheDatabase()
    {
        await using var world = await StartAsync(null);
        world.Gate.UntilNext().Should().Be(UsageGate.MaxSleep);
        await world.Services.DisposeAsync();
        await world.Gate.RunDueAsync(Ct);
    }
}
