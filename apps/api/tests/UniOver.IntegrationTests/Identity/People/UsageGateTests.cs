using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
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
            Guid userId, DateTimeOffset since, DateTimeOffset until, IReadOnlyCollection<Guid>? things, CancellationToken cancellationToken)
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

    /// <summary>Runs <see cref="Next"/> once, in the place of the saving of the closing line.</summary>
    private sealed class SaveTrap : SaveChangesInterceptor
    {
        public Action? Next { get; set; }

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var next = Next;
            Next = null;
            next?.Invoke();
            cancellationToken.ThrowIfCancellationRequested();
            return ValueTask.FromResult(result);
        }
    }

    private sealed record World(UsageGate Gate, FakeTimeProvider Time, Heard Heard, Computer Computer, SaveTrap Save, Guid Person, TestDatabase Database, ServiceProvider Services)
        : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => Services.DisposeAsync();
    }

    private Task<World> StartAsync(int? minutes, params HourRange[] hours) =>
        StartWithAsync([new DayUsageRule(DayOfWeek.Wednesday, minutes, hours)]);

    private async Task<World> StartWithAsync(IReadOnlyList<DayUsageRule> rules)
    {
        var database = await postgres.CreateMigratedDatabaseAsync(IdentityApp.CreateContext);
        var time = new FakeTimeProvider(PeopleKit.Wednesday);
        var person = User.CreateGuest("bia@uniover.test", "Bia", "hash", time.GetUtcNow());
        await using (var db = IdentityApp.CreateContext(database.OwnerConnection))
        {
            db.Users.Add(person);
            db.UsageLimits.Add(UsageLimit.Create(
                person.Id, AccessPermissions.PcModule, rules, person.Id, time.GetUtcNow()));
            await db.SaveChangesAsync(Ct);
        }

        var heard = new Heard();
        var computer = new Computer(time.GetUtcNow());
        var save = new SaveTrap();
        var options = Options.Create(new IdentityModuleOptions());
        var services = new ServiceCollection()
            .AddLogging()
            .AddScoped(_ => new IdentityDbContext(
                new DbContextOptionsBuilder<IdentityDbContext>(IdentityApp.ContextOptions(database.RuntimeConnection)).AddInterceptors(save).Options))
            .AddSingleton<IOptions<IdentityModuleOptions>>(options)
            .AddSingleton<IUsageTimeSource>(computer)
            .AddSingleton<IUserAccessListener>(heard)
            .AddScoped<UserAccessNotifier>()
            .AddScoped<UsageTimeReader>()
            .BuildServiceProvider();
        var gate = new UsageGate(services.GetRequiredService<IServiceScopeFactory>(), time, options, NullLogger<UsageGate>.Instance);
        return new World(gate, time, heard, computer, save, person.Id, database, services);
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
    public async Task ANoticeStillWaiting_IsDropped_WhenTheModuleOpenedAgain()
    {
        await using var world = await StartAsync(20);
        await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);
        world.Time.Advance(TimeSpan.FromMinutes(20));
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).Reason.Should().Be(UsageClosed.Minutes);

        // More minutes and a new channel, before the worker delivers the notice of the closing.
        await GiveAsync(world, 10);
        world.Gate.Recheck(world.Person);
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).IsOpen.Should().BeTrue();
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().BeEmpty("the closing is from before the minutes that were given");

        world.Time.Advance(TimeSpan.FromMinutes(10));
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().ContainSingle("the new end of the minutes ends the channel");
    }

    [Fact]
    public async Task ANoticeFromBeforeAReopening_IsDropped_EvenWhenNobodyAskedAgain()
    {
        await using var world = await StartAsync(20);
        world.Time.Advance(TimeSpan.FromMinutes(20));
        await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);

        // The minutes are in the database, but this instance was not told yet.
        await GiveAsync(world, 10);
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().BeEmpty();

        world.Time.Advance(TimeSpan.FromMinutes(10));
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().ContainSingle("what stayed open is still followed");
    }

    [Theory]
    [InlineData(null)]
    [InlineData(1)]
    public async Task AChannelOpenSinceTheDayBefore_EndsWithTheNextDay_WithoutAnyRequest(int? minutes)
    {
        // Wednesday has no limit and Thursday closes two minutes after midnight, or as soon as its only minute is spent.
        await using var world = await StartWithAsync(
            [new DayUsageRule(DayOfWeek.Thursday, minutes, minutes is null ? [new HourRange(0, 2)] : [])]);
        world.Time.Advance(TimeSpan.FromHours(9) - TimeSpan.FromMinutes(1));
        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).ClosesAt.Should().BeNull("Thursday starts open");

        world.Time.Advance(TimeSpan.FromMinutes(1));
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().BeEmpty();

        world.Time.Advance(TimeSpan.FromMinutes(2));
        await world.Gate.RunDueAsync(Ct);
        world.Heard.Changes.Should().ContainSingle().Which.Module.Should().Be(AccessPermissions.PcModule);
    }

    [Fact]
    public async Task WhoStoppedAsking_IsNotFollowedDayAfterDay()
    {
        await using var world = await StartWithAsync([new DayUsageRule(DayOfWeek.Friday, 30, [])]);
        await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);

        world.Time.Advance(TimeSpan.FromHours(9));
        await world.Gate.RunDueAsync(Ct);
        await world.Services.DisposeAsync();
        world.Time.Advance(TimeSpan.FromDays(1));
        world.Gate.UntilNext().Should().Be(UsageGate.MaxSleep);
    }

    private static async Task GiveAsync(World world, int minutes)
    {
        await using var db = IdentityApp.CreateContext(world.Database.OwnerConnection);
        db.UsageExtras.Add(UsageExtra.Create(
            world.Person, AccessPermissions.PcModule, new DateOnly(2026, 12, 16), minutes, world.Person, world.Time.GetUtcNow()));
        await db.SaveChangesAsync(Ct);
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
    public async Task AClosingLineThatIsNotSaved_IsSavedLater_WithoutAnyRequest()
    {
        await using var world = await StartAsync(0);
        world.Save.Next = () => throw new InvalidOperationException("the database is away");

        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).Reason.Should().Be(UsageClosed.Minutes);
        await world.Gate.RunDueAsync(Ct);
        (await ClosedAsync(world)).Should().BeEmpty();

        world.Time.Advance(UsageGate.MaxSleep);
        await world.Gate.RunDueAsync(Ct);
        await world.Gate.RunDueAsync(Ct);
        (await ClosedAsync(world)).Should().Equal("module:pc|minutes");
        world.Heard.Changes.Should().ContainSingle("what was open already ended the first time");
        world.Gate.UntilNext().Should().Be(UsageGate.MaxSleep);
    }

    [Fact]
    public async Task AClosingLineOfARequestThatIsCancelled_IsSavedByTheNextOne()
    {
        await using var world = await StartAsync(0);
        using var request = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        world.Save.Next = request.Cancel;

        var cancelled = () => world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, request.Token);
        await cancelled.Should().ThrowAsync<OperationCanceledException>();
        (await ClosedAsync(world)).Should().BeEmpty();

        (await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct)).Reason.Should().Be(UsageClosed.Minutes);
        (await ClosedAsync(world)).Should().Equal("module:pc|minutes");
    }

    [Fact]
    public async Task TwoDaysInARowWithoutMinutes_LeaveALineEach()
    {
        await using var world = await StartWithAsync([new DayUsageRule(DayOfWeek.Wednesday, 0, []), new DayUsageRule(DayOfWeek.Thursday, 0, [])]);
        var first = await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);
        world.Time.Advance(TimeSpan.FromDays(1));
        var second = await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);

        second.OpensAt.Should().Be(first.OpensAt, "both days open on Friday");
        (await ClosedAsync(world)).Should().Equal("module:pc|minutes", "module:pc|minutes");
    }

    [Fact]
    public async Task TheSameDayClosedForAnotherReason_LeavesALineForEachReason()
    {
        // The hours end at 15:00, and an open channel then spends the minutes: both open again at 08:00 of the next Wednesday.
        await using var world = await StartWithAsync(
            [new DayUsageRule(DayOfWeek.Wednesday, 30, [new HourRange(8 * 60, 15 * 60)]), .. Enum.GetValues<DayOfWeek>()
                .Where(d => d != DayOfWeek.Wednesday).Select(d => new DayUsageRule(d, 0, []))]);
        var hours = await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);
        world.Time.Advance(TimeSpan.FromMinutes(40));
        var minutes = await world.Gate.CheckAsync(world.Person, AccessPermissions.PcModule, Ct);

        (hours.Reason, minutes.Reason).Should().Be((UsageClosed.Hours, UsageClosed.Minutes));
        minutes.OpensAt.Should().Be(hours.OpensAt);
        (await ClosedAsync(world)).Should().BeEquivalentTo("module:pc|hours", "module:pc|minutes");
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
