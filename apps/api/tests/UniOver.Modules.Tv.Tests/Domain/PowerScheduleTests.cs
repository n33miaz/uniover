using AwesomeAssertions;
using Schedule = UniOver.Modules.Tv.Domain.PowerSchedule;

namespace UniOver.Modules.Tv.Tests.Domain;

public class PowerScheduleTests
{
    private const string Zone = "America/Sao_Paulo";
    private static readonly DateTimeOffset Now = new(2026, 10, 31, 12, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset Due = Now.AddHours(2);
    private static readonly TimeSpan Lease = TimeSpan.FromMinutes(1);
    private static readonly Guid Tv = Guid.NewGuid();
    private static readonly Guid Person = Guid.NewGuid();

    private static Schedule NewSchedule() => Schedule.Create(Tv, "agent-sala", Person, false, Due, Zone, Now);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ANewSchedule_IsPendingAtVersionOne_WithWhatWasAsked(bool asOwner)
    {
        var schedule = Schedule.Create(Tv, "agent-sala", Person, asOwner, Due, Zone, Now);

        schedule.Id.Should().NotBeEmpty();
        schedule.TvId.Should().Be(Tv);
        schedule.AgentSlug.Should().Be("agent-sala");
        schedule.RequestedBy.Should().Be(Person);
        schedule.RequestedAsOwner.Should().Be(asOwner);
        schedule.DueAtUtc.Should().Be(Due);
        schedule.TimeZone.Should().Be(Zone);
        schedule.Status.Should().Be(Schedule.Pending);
        schedule.Version.Should().Be(1);
        schedule.CreatedAt.Should().Be(Now);
        schedule.UpdatedAt.Should().Be(Now);
        schedule.Result.Should().BeNull();
        schedule.Reason.Should().BeNull();
        schedule.LeaseUntil.Should().BeNull();
    }

    [Fact]
    public void TwoSchedules_HaveDifferentIds() => NewSchedule().Id.Should().NotBe(NewSchedule().Id);

    [Fact]
    public void AChange_ReplacesTheRequest_AndKeepsTheTvAndTheAgent()
    {
        var schedule = NewSchedule();
        var id = schedule.Id;
        var other = Guid.NewGuid();

        schedule.Change(Due.AddHours(1), "UTC", other, true, Now.AddMinutes(5));

        schedule.DueAtUtc.Should().Be(Due.AddHours(1));
        schedule.TimeZone.Should().Be("UTC");
        schedule.RequestedBy.Should().Be(other);
        schedule.RequestedAsOwner.Should().BeTrue();
        schedule.UpdatedAt.Should().Be(Now.AddMinutes(5));
        schedule.Version.Should().Be(2);
        schedule.Id.Should().Be(id);
        schedule.TvId.Should().Be(Tv);
        schedule.AgentSlug.Should().Be("agent-sala");
        schedule.CreatedAt.Should().Be(Now);
        schedule.Status.Should().Be(Schedule.Pending);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0L)]
    public void RepeatingTheCreation_IsRecognised(long? version) =>
        NewSchedule().IsRepeatOf(version, Due, Zone, Person).Should().BeTrue();

    [Fact]
    public void RepeatingAChange_IsRecognisedByTheVersionBeforeIt()
    {
        var schedule = NewSchedule();
        schedule.Change(Due.AddHours(1), Zone, Person, false, Now);

        schedule.IsRepeatOf(1, Due.AddHours(1), Zone, Person).Should().BeTrue();
        schedule.IsRepeatOf(null, Due.AddHours(1), Zone, Person).Should().BeFalse();
        schedule.IsRepeatOf(2, Due.AddHours(1), Zone, Person).Should().BeFalse();
    }

    [Theory]
    [InlineData(1L)]
    [InlineData(-1L)]
    public void AnotherVersion_IsNotARepeat(long version) =>
        NewSchedule().IsRepeatOf(version, Due, Zone, Person).Should().BeFalse();

    [Fact]
    public void ADifferentTimeZoneOrPerson_IsNotARepeat()
    {
        var schedule = NewSchedule();

        schedule.IsRepeatOf(null, Due, "UTC", Person).Should().BeFalse();
        schedule.IsRepeatOf(null, Due, Zone, Guid.NewGuid()).Should().BeFalse();
    }

    [Fact]
    public void TheDueInstant_IsComparedToTheTick_WhateverTheOffset()
    {
        var schedule = NewSchedule();

        schedule.IsRepeatOf(null, Due.AddTicks(1), Zone, Person).Should().BeFalse();
        schedule.IsRepeatOf(null, Due.ToOffset(TimeSpan.FromHours(-3)), Zone, Person).Should().BeTrue();
    }

    [Theory]
    [InlineData(Schedule.Dispatching)]
    [InlineData(Schedule.Completed)]
    [InlineData(Schedule.Cancelled)]
    public void AScheduleThatIsNoLongerPending_IsNeverARepeat(string status)
    {
        var schedule = NewSchedule();
        switch (status)
        {
            case Schedule.Dispatching: schedule.BeginDispatch(Now, Lease); break;
            case Schedule.Completed: schedule.Finish("sent", Now); break;
            default: schedule.Cancel("asked", Now); break;
        }

        schedule.Status.Should().Be(status);
        schedule.IsRepeatOf(schedule.Version - 1, Due, Zone, Person).Should().BeFalse();
    }

    [Fact]
    public void ADispatch_ReservesTheScheduleForTheLease()
    {
        var schedule = NewSchedule();

        schedule.BeginDispatch(Due, Lease);

        schedule.Status.Should().Be(Schedule.Dispatching);
        schedule.LeaseUntil.Should().Be(Due + Lease);
        schedule.UpdatedAt.Should().Be(Due);
        schedule.Version.Should().Be(2);
    }

    [Fact]
    public void AReleasedDispatch_IsPendingAgain_AtTheVersionThePersonSaw()
    {
        var schedule = NewSchedule();
        schedule.BeginDispatch(Due, Lease);
        var retryAfter = TimeSpan.FromSeconds(30);

        schedule.ReleaseDispatch(Due.AddSeconds(1), retryAfter);

        schedule.Status.Should().Be(Schedule.Pending);
        schedule.LeaseUntil.Should().Be(Due.AddSeconds(1) + retryAfter);
        schedule.UpdatedAt.Should().Be(Due.AddSeconds(1));
        schedule.Version.Should().Be(1);
        schedule.IsRepeatOf(null, Due, Zone, Person).Should().BeTrue();
    }

    [Fact]
    public void ACancellation_KeepsTheReason_AndDropsTheLease()
    {
        var schedule = NewSchedule();
        schedule.BeginDispatch(Due, Lease);

        schedule.Cancel("asked", Due.AddSeconds(1));

        schedule.Status.Should().Be(Schedule.Cancelled);
        schedule.Reason.Should().Be("asked");
        schedule.Result.Should().BeNull();
        schedule.LeaseUntil.Should().BeNull();
        schedule.UpdatedAt.Should().Be(Due.AddSeconds(1));
        schedule.Version.Should().Be(3);
    }

    [Fact]
    public void AFinishedDispatch_KeepsTheResult_AndDropsTheLease()
    {
        var schedule = NewSchedule();
        schedule.BeginDispatch(Due, Lease);

        schedule.Finish("sent", Due.AddSeconds(1));

        schedule.Status.Should().Be(Schedule.Completed);
        schedule.Result.Should().Be("sent");
        schedule.Reason.Should().BeNull();
        schedule.LeaseUntil.Should().BeNull();
        schedule.UpdatedAt.Should().Be(Due.AddSeconds(1));
        schedule.Version.Should().Be(3);
    }
}
