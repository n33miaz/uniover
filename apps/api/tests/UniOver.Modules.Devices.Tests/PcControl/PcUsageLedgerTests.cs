using AwesomeAssertions;
using Microsoft.Extensions.Options;
using UniOver.Modules.Devices.Features.PcControl;
using UniOver.Modules.Devices.Features.PcUsageTime;

namespace UniOver.Modules.Devices.Tests.PcControl;

/// <summary>What is known of the use of the PCs before it is written (ADR 0051).</summary>
public sealed class PcUsageLedgerTests
{
    private static readonly Guid Alice = Guid.NewGuid();
    private static readonly Guid Bruno = Guid.NewGuid();
    private static readonly Guid Pc = Guid.NewGuid();

    private readonly FakeTimeProvider _time = new(new DateTimeOffset(2026, 12, 16, 12, 0, 0, TimeSpan.Zero));

    private PcUsageLedger Ledger() => new(_time, Options.Create(new DevicesModuleOptions()));

    [Fact]
    public void CommandsCloseTogether_AreOneStretch_ForEachPersonAndPc()
    {
        var ledger = Ledger();
        var start = _time.GetUtcNow();
        ledger.Command(Alice, Pc);
        _time.Advance(TimeSpan.FromSeconds(20));
        ledger.Command(Alice, Pc);
        ledger.Command(Bruno, Pc);
        ledger.Command(Alice, Guid.NewGuid());

        var uses = ledger.Pending();
        uses.Should().HaveCount(3);
        var joined = uses.Single(u => u.UserId == Alice && u.AgentId == Pc);
        (joined.From, joined.To, joined.Actions).Should().Be((start, start.AddSeconds(20), 2));
    }

    [Fact]
    public void WhileNothingCanBeWritten_AStretchDoesNotGrowOverTheTimeWithoutUse()
    {
        var ledger = Ledger();
        ledger.Command(Alice, Pc);
        _time.Advance(TimeSpan.FromHours(2));
        ledger.Command(Alice, Pc);

        ledger.Pending().Should().HaveCount(2).And.OnlyContain(u => u.From == u.To && u.Actions == 1);
    }

    [Fact]
    public void WhatGrewWhileItWasWritten_StaysToBeWrittenOverTheSameRow()
    {
        var ledger = Ledger();
        ledger.Command(Alice, Pc);
        ledger.Command(Bruno, Pc);
        var writing = ledger.Pending();
        ledger.Command(Alice, Pc);

        ledger.Written(writing);

        var left = ledger.Pending().Should().ContainSingle().Subject;
        left.Actions.Should().Be(2);
        writing.Should().Contain(u => u.Id == left.Id);
    }

    [Fact]
    public void AChannel_IsKnownByWhatItCarried_AndOnlyWithThePc()
    {
        var sessions = new PcRtcSessions(_time);
        var opened = _time.GetUtcNow();
        var pc = sessions.Open(Alice, Pc, "pc-casa");
        var tv = sessions.Open(Bruno, Pc, "pc-sala", scopes: PcRtcScopes.Tv, tvId: Guid.NewGuid());
        _time.Advance(TimeSpan.FromMinutes(1));
        sessions.UseOf(pc.Id).Should().BeNull("it carried nothing");

        sessions.RecordUsage(pc.Id, Alice, 12);
        sessions.RecordUsage(tv.Id, Bruno, 12);
        sessions.UseOf(pc.Id).Should().Be(new PcUse(pc.Id, Alice, Pc, opened, opened.AddMinutes(1), 12, IsChannel: true));
        sessions.UseOf(tv.Id).Should().BeNull("the time of the TV is counted by its own module");

        sessions.TakeOwned(pc.Id, Alice);
        _time.Advance(TimeSpan.FromSeconds(30));
        sessions.RecordUsage(pc.Id, Alice, 20);
        sessions.UseOf(pc.Id).Should().Be(
            new PcUse(pc.Id, Alice, Pc, opened, opened.AddMinutes(1), 20, IsChannel: true), "it ended when it closed");
    }

    [Theory]
    [InlineData(60, 35, true)]
    [InlineData(5, 31, true)]
    [InlineData(600, 3650, true)]
    [InlineData(4, 35, false)]
    [InlineData(601, 35, false)]
    [InlineData(60, 30, false)]
    [InlineData(60, 3651, false)]
    public void TheOptions_KeepWhatThePanelReads(int save, int retention, bool valid) =>
        DevicesModuleOptions.IsValid(new DevicesModuleOptions
        {
            PcUsageTime = new PcUsageTimeOptions { SaveSeconds = save, RetentionDays = retention },
        }).Should().Be(valid);
}
