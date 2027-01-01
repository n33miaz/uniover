using AwesomeAssertions;
using Microsoft.Extensions.Logging;
using UniOver.Modules.Identity.Domain;
using UniOver.Modules.Identity.Features.SessionEnds;
using UniOver.Modules.Identity.Security;

namespace UniOver.Modules.Identity.Tests.Security;

public sealed class SessionEndLogTests
{
    [Theory]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1", "safari")]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", "safari")]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1", "chrome")]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0", "edge")]
    [InlineData("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0 Mobile Safari/537.36", "samsung")]
    [InlineData("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "firefox")]
    [InlineData("curl/8.5", "other")]
    [InlineData("", "unknown")]
    [InlineData(null, "unknown")]
    public void BrowserFamily_ComesFromAClosedList(string? userAgent, string family) =>
        SessionEndLog.BrowserFamily(userAgent).Should().Be(family);

    [Fact]
    public void Write_KeepsOnlyTheFourClosedFields_WhateverTheClientSent()
    {
        var logger = new EntryLogger();
        var client = new ClientInfo(
            "203.0.113.7", "Mozilla/5.0 AppleWebKit/605.1.15 pessoa@uniover.test uo_rt=segredo-do-cookie", "chave-do-aparelho",
            "id-do-desafio.nonce", "prova-assinada", "iphone", Installed: true);

        new SessionEndLog(logger, NewCounter()).Write(RevokeReasons.Logout, client);

        var entry = logger.Entries.Should().ContainSingle().Which;
        entry.Level.Should().Be(LogLevel.Information);
        entry.Text.Should().Be("Session ended: reason=logout browser=safari platform=iphone installed=yes");

        // Os campos estruturados também vão para o JSON do log: nada além destes quatro e do modelo da mensagem.
        entry.Fields.Where(f => f.Key != "{OriginalFormat}").Should().BeEquivalentTo(new Dictionary<string, object?>
        {
            ["Reason"] = "logout", ["Browser"] = "safari", ["Platform"] = "iphone", ["Installed"] = "yes",
        });
    }

    [Theory]
    [InlineData(null, null, null, "reason=unknown browser=unknown platform=unknown installed=unknown")]
    [InlineData("expired", "pc", false, "reason=expired browser=unknown platform=pc installed=no")]
    public void Write_NamesWhatTheClientDidNotSay(string? reason, string? platform, bool? installed, string expected)
    {
        var logger = new EntryLogger();

        new SessionEndLog(logger, NewCounter()).Write(reason, new ClientInfo(null, null, Platform: platform, Installed: installed));

        logger.Entries.Should().ContainSingle().Which.Text.Should().Be("Session ended: " + expected);
    }

    [Fact]
    public void Write_WithInformationTurnedOff_WritesNothing()
    {
        var logger = new EntryLogger { Minimum = LogLevel.Warning };

        new SessionEndLog(logger, NewCounter()).Write(RevokeReasons.Logout, new ClientInfo(null, null));

        logger.Entries.Should().BeEmpty();
    }

    private static SessionEndCounter NewCounter() => new(TimeProvider.System);

    [Theory]
    [InlineData(LogLevel.Trace)]
    [InlineData(LogLevel.Warning)]
    public void Write_CountsEachEndOnce_EvenWithTheLogTurnedOff(LogLevel minimum)
    {
        var counter = NewCounter();
        var log = new SessionEndLog(new EntryLogger { Minimum = minimum }, counter);
        var client = new ClientInfo("203.0.113.7", "pessoa@uniover.test AppleWebKit/605", "chave-do-aparelho", Platform: "iphone", Installed: true);

        log.Write(RevokeReasons.Logout, client);
        log.Write(RevokeReasons.Logout, client);
        log.Write(null, new ClientInfo(null, null));

        var counts = counter.Take();
        counts.Should().HaveCount(2);
        var end = counts.Single(c => c.Key.Reason == "logout");
        end.Value.Should().Be(2);
        end.Key.Should().Be(new SessionEnd(end.Key.Day, "logout", "safari", "iphone", "yes"));
        counts.Keys.Should().Contain(new SessionEnd(end.Key.Day, "unknown", "unknown", "unknown", "unknown"));
        counter.Take().Should().BeEmpty("what was taken is not counted again");
    }

    [Theory]
    [InlineData("no-cookie", 0)]
    [InlineData("unknown-token", 0)]
    [InlineData("expired", 1)]
    public void WriteUnlessProving_LeavesTheCountToTheProof(string reason, int counted)
    {
        var counter = NewCounter();

        new SessionEndLog(new EntryLogger(), counter).WriteUnlessProving(reason, new ClientInfo(null, null, WillProveDevice: true));

        counter.Take().Should().HaveCount(counted);
    }

    [Fact]
    public void Write_WithTheQueueFull_DropsTheCountAndKeepsTheLogLine()
    {
        var counter = NewCounter();
        var logger = new EntryLogger();
        var log = new SessionEndLog(logger, counter);

        for (var i = 0; i < SessionEndCounter.Capacity + 5; i++)
        {
            log.Write("expired", new ClientInfo(null, null));
        }

        counter.Take().Values.Sum().Should().Be(SessionEndCounter.Capacity);
        logger.Entries.Should().HaveCount(SessionEndCounter.Capacity + 5);
    }

    private sealed record Entry(LogLevel Level, string Text, IReadOnlyList<KeyValuePair<string, object?>> Fields);

    private sealed class EntryLogger : ILogger<SessionEndLog>
    {
        public LogLevel Minimum { get; init; } = LogLevel.Trace;

        public List<Entry> Entries { get; } = [];

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= Minimum;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Entries.Add(new Entry(logLevel, formatter(state, exception), [.. (IEnumerable<KeyValuePair<string, object?>>)state!]));
    }
}
