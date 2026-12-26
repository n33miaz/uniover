using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using UniOver.Modules.Identity.Audit;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Persistence;
using UniOver.SharedKernel.Audit;

namespace UniOver.Modules.Identity.Tests.Audit;

public sealed class IdentityAuditSourceTests : IDisposable
{
    private static readonly DateTimeOffset At = new(2026, 10, 21, 12, 0, 0, TimeSpan.Zero);
    private static readonly Guid Person = Guid.Parse("11111111-1111-7111-8111-111111111111");
    private static readonly Guid Other = Guid.Parse("22222222-2222-7222-8222-222222222222");

    private readonly IdentityDbContext _db = new(
        new DbContextOptionsBuilder<IdentityDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString("N")).Options);

    public void Dispose() => _db.Dispose();

    private static LoginAuditEntry Entry(string eventName, Guid? user = null, string? detail = null, int minute = 0) =>
        LoginAuditEntry.Create(user, eventName, At.AddMinutes(minute), "203.0.113.7", "browser/1.0", detail);

    private async Task SeedAsync(params LoginAuditEntry[] entries)
    {
        _db.LoginAudit.AddRange(entries);
        await _db.SaveChangesAsync(TestContext.Current.CancellationToken);
    }

    private Task<IReadOnlyList<AuditRecord>> ReadAsync(AuditQuery query) =>
        new IdentityAuditSource(_db).ReadAsync(query, TestContext.Current.CancellationToken);

    [Fact]
    public async Task PersonFilter_ReturnsFailedRecoveriesByResetLinkAndByRecoveryCode()
    {
        // The reset link has no signed-in user; the recovery code is typed inside a session.
        var byLink = Entry(AuditEvents.PasswordRecoveryFailed, detail: AuditAboutAccount.Detail(Person));
        var byCode = Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: 1);
        await SeedAsync(byLink, byCode);

        var records = await ReadAsync(new AuditQuery(10, PersonId: Person));

        records.Select(r => (r.Id, r.ActorId, r.TargetUserId, r.Detail, r.Outcome)).Should().Equal(
            (byCode.Id, Person, null, null, AuditOutcome.Failure),
            (byLink.Id, null, Person, null, AuditOutcome.Failure));
    }

    [Fact]
    public async Task PersonFilter_LeavesOutEveryRowOfAnotherAccount()
    {
        await SeedAsync(
            Entry(AuditEvents.PasswordRecoveryFailed, detail: AuditAboutAccount.Detail(Other)),
            Entry(AuditEvents.PasswordRecoveryFailed, Other),
            Entry(AuditEvents.PasswordRecoveryRequested, detail: AuditAboutAccount.Detail(Other)),
            Entry(AuditEvents.PasswordRecoveryFailed),
            // The id only names the affected account at the start of the detail of the listed events.
            Entry(AuditEvents.PasswordRecoveryFailed, detail: $"{Other:N}|{Person:N}"),
            Entry(AuditEvents.ProfileUpdated, Other, AuditAboutAccount.Detail(Person)));

        var records = await ReadAsync(new AuditQuery(10, PersonId: Person));

        records.Should().BeEmpty();
    }

    [Fact]
    public async Task PersonFilter_IncludesWhatSomeoneElseDidToTheAccount()
    {
        var changed = Entry(AuditEvents.PermissionsChanged, Other, $"{Person:N}|+module:tv");
        await SeedAsync(changed);

        var records = await ReadAsync(new AuditQuery(10, PersonId: Person));

        records.Should().ContainSingle().Which.Id.Should().Be(changed.Id);
    }

    [Theory]
    [InlineData(AuditOutcome.Failure, AuditEvents.PasswordRecoveryFailed)]
    [InlineData(AuditOutcome.Success, AuditEvents.PasswordRecoveryRequested)]
    [InlineData(AuditOutcome.Denied, AuditEvents.LoginLocked)]
    public async Task OutcomeFilter_CombinesWithThePersonFilter(AuditOutcome outcome, string expected)
    {
        var detail = AuditAboutAccount.Detail(Person);
        await SeedAsync(
            Entry(AuditEvents.PasswordRecoveryFailed, detail: detail),
            Entry(AuditEvents.PasswordRecoveryRequested, detail: detail),
            Entry(AuditEvents.LoginLocked, detail: detail),
            Entry(AuditEvents.PasswordRecoveryFailed, detail: AuditAboutAccount.Detail(Other)));

        var records = await ReadAsync(new AuditQuery(10, PersonId: Person, Outcome: outcome));

        records.Should().ContainSingle().Which.Action.Should().Be(expected);
    }

    [Fact]
    public async Task ActionFilter_ReturnsOnlyTheFailedRecoveries()
    {
        var failed = Entry(AuditEvents.PasswordRecoveryFailed, Person);
        await SeedAsync(failed, Entry(AuditEvents.PasswordRecovered, Person), Entry(AuditEvents.LoginFailed, Person));

        var records = await ReadAsync(new AuditQuery(10, Actions: [AuditEvents.PasswordRecoveryFailed]));
        var unfiltered = await ReadAsync(new AuditQuery(10, Actions: []));

        records.Should().ContainSingle().Which.Id.Should().Be(failed.Id);
        unfiltered.Should().HaveCount(3, "an empty list is no filter");
    }

    [Fact]
    public async Task TimeRange_IncludesTheStartAndExcludesTheEnd()
    {
        var atStart = Entry(AuditEvents.PasswordRecoveryFailed, Person);
        await SeedAsync(
            Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: -1),
            atStart,
            Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: 1));

        var records = await ReadAsync(new AuditQuery(10, From: At, To: At.AddMinutes(1)));

        records.Should().ContainSingle().Which.Id.Should().Be(atStart.Id);
    }

    [Fact]
    public async Task Rows_ComeNewestFirst_ThenByIdDescending_AndTheLimitKeepsTheFirstOnes()
    {
        var oldest = Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: -1);
        var newest = Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: 1);
        var tied = Tied(3);
        await SeedAsync([tied[1], oldest, tied[2], newest, tied[0]]);

        var all = await ReadAsync(new AuditQuery(10));
        var limited = await ReadAsync(new AuditQuery(2));

        all.Select(r => r.Id).Should().Equal(newest.Id, tied[0].Id, tied[1].Id, tied[2].Id, oldest.Id);
        limited.Select(r => r.Id).Should().Equal(newest.Id, tied[0].Id);
    }

    [Fact]
    public async Task Cursor_OfThisSource_ContinuesInsideTheSameInstantWithoutRepeating()
    {
        var tied = Tied(3);
        var older = Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: -1);
        await SeedAsync([.. tied, older]);

        var first = await ReadAsync(new AuditQuery(2, PersonId: Person));
        var second = await ReadAsync(new AuditQuery(2, PersonId: Person, After: AuditCursor.Of(first[^1])));

        first.Select(r => r.Id).Should().Equal(tied[0].Id, tied[1].Id);
        second.Select(r => r.Id).Should().Equal(tied[2].Id, older.Id);
    }

    // At the same instant the source with the greater name comes first: "tv" before "identity" before "devices".
    [Theory]
    [InlineData("tv", true)]
    [InlineData("devices", false)]
    public async Task Cursor_OfAnotherSource_KeepsTheSameInstantOnlyWhenThisSourceComesAfterIt(string module, bool kept)
    {
        var same = Entry(AuditEvents.PasswordRecoveryFailed, Person);
        var older = Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: -1);
        var newer = Entry(AuditEvents.PasswordRecoveryFailed, Person, minute: 1);
        await SeedAsync(same, older, newer);

        var records = await ReadAsync(new AuditQuery(10, After: new AuditCursor(At, module, Guid.Empty)));

        records.Select(r => r.Id).Should().Equal(kept ? [same.Id, older.Id] : [older.Id]);
    }

    /// <summary>Failed recoveries at one instant, listed in the order they must be read.</summary>
    private static LoginAuditEntry[] Tied(int count) =>
    [
        .. Enumerable.Range(0, count)
            .Select(_ => Entry(AuditEvents.PasswordRecoveryFailed, Person))
            .OrderByDescending(e => e.Id),
    ];
}
