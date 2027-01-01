using System.Net;
using AwesomeAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using UniOver.IntegrationTests.Devices.Transport;
using UniOver.IntegrationTests.Guards;
using UniOver.IntegrationTests.Infrastructure;
using UniOver.Modules.Tv.Ports;

namespace UniOver.IntegrationTests.Tv;

public sealed partial class TvConfigTests
{
    // ----- o efeito na TV -----

    [Fact]
    public async Task Switching_SendsTheNextCommandsToTheNewComputer_AndIgnoresTheOldOne()
    {
        // A variável segue apontando para o computador antigo: é a linha salva que manda.
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var second = await app.PairAsync("PC Novo");
        await using var oldAgent = await app.ConnectAndWaitAsync();
        await using var newAgent = await app.ConnectAsync(second);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(second.Slug)?.Connected == true, "computador novo conectado");

        (await SendKeyAsync(app, oldAgent)).Should().Be(HttpStatusCode.OK);
        using (var bind = await BindAsync(app, new { agentSlug = second.Slug }))
        {
            bind.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        // Daqui em diante o antigo fica ouvindo: qualquer mensagem que a API lhe mandasse terminaria esta leitura.
        var oldAgentHears = oldAgent.ReceiveAsync();

        var request = app.PostAsync("/api/v1/tv/keys", new { key = "MUTE" });
        var command = await TvApp.NextCommandAsync(newAgent);
        command.GetProperty("target").GetString().Should().Be($"agent:{second.Slug}");
        command.GetProperty("body").GetProperty("key").GetString().Should().Be("MUTE");
        await TvApp.ReplyAsync(newAgent, command);
        using (var delivered = await Within(request))
        {
            delivered.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        // O antigo não recebeu nada depois da troca. Revogá-lo fecha a sessão dele: a leitura pendente só termina com o
        // fechamento (nulo), sem ter visto mensagem nenhuma.
        oldAgentHears.IsCompleted.Should().BeFalse("o comando foi para o computador novo");
        using (var revoke = await app.PostAsync($"/api/v1/devices/agents/{app.Agent.Id}/revoke"))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await Within(oldAgentHears)).Should().BeNull("só o fechamento da sessão chegou ao computador antigo");

        await using var db = app.Db();
        var keys = await db.CommandAudit.AsNoTracking().Where(a => a.Command == "tv.key").OrderBy(a => a.OccurredAt).ThenBy(a => a.Id).ToListAsync(Ct);
        keys.Select(k => k.AgentId).Should().BeEquivalentTo([TvApp.AgentSlug, second.Slug]);
    }

    [Fact]
    public async Task Switching_StopsTrustingTheOldComputersMessages_AndStartsTrustingTheNewOne()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var second = await app.PairAsync("PC Novo");
        await using var oldAgent = await app.ConnectAndWaitAsync();
        await using var newAgent = await app.ConnectAsync(second);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(second.Slug)?.Connected == true, "computador novo conectado");
        (await BindAsync(app, new { agentSlug = second.Slug })).Dispose();

        // O antigo ainda fala (estado e lista de apps), mas já não vale; o novo vale.
        await oldAgent.SendTextAsync(oldAgent.Envelope("tv.state.v1", TvApp.StateBody(power: "on", volume: 99)));
        await oldAgent.SendTextAsync(oldAgent.Envelope("tv.apps.v1", TvApp.AppsBody(("com.antigo.app", "Do antigo"))));
        await newAgent.SendTextAsync(newAgent.Envelope("tv.state.v1", TvApp.StateBody(power: "off", volume: 3)));
        await TvApp.WaitUntilAsync(async () =>
        {
            using var s = await app.GetAsync("/api/v1/tv/state");
            return (await TvApp.JsonAsync(s)).GetProperty("power").GetString() == "off";
        }, "estado do computador novo");

        using var state = await app.GetAsync("/api/v1/tv/state");
        var body = await TvApp.JsonAsync(state);
        body.GetProperty("volume").GetInt32().Should().Be(3);
        body.GetProperty("agentOnline").GetBoolean().Should().BeTrue();

        await using var db = app.Db();
        (await db.Shortcuts.CountAsync(Ct)).Should().Be(0, "a lista de apps do computador antigo foi ignorada");
    }

    [Fact]
    public async Task Switching_TellsTheOpenScreens_EvenWhenTheNewComputerWasNeverSeen()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var second = await app.PairAsync("PC Novo");
        await using var oldAgent = await app.ConnectAndWaitAsync();
        await oldAgent.SendTextAsync(oldAgent.Envelope("tv.state.v1", TvApp.StateBody(power: "on", volume: 21)));
        await TvApp.WaitUntilAsync(async () =>
        {
            using var s = await app.GetAsync("/api/v1/tv/state");
            return (await TvApp.JsonAsync(s)).GetProperty("power").GetString() == "on";
        }, "estado do computador antigo");

        var ticket = await app.StreamTicketAsync();
        using var stream = await app.OpenEventsAsync(ticket);
        using var reader = new SseReader(await stream.Content.ReadAsStreamAsync(Ct));
        var first = (await reader.NextAsync())!;
        first.EventType.Should().Be("tv.state");
        first.Data!.Value.GetProperty("power").GetString().Should().Be("on");
        (await reader.NextAsync())!.EventType.Should().Be("tv.shortcuts");

        (await BindAsync(app, new { agentSlug = second.Slug })).Dispose();

        var afterSwitch = (await reader.NextAsync())!;
        afterSwitch.EventType.Should().Be("tv.state");
        afterSwitch.Data!.Value.GetProperty("agentOnline").GetBoolean().Should().BeFalse("o computador novo ainda não conectou");
        afterSwitch.Data!.Value.GetProperty("power").GetString().Should().Be("unknown", "o estado do antigo não vale para o novo");

        // Quando o novo conecta, a tela é avisada pela presença, sem ninguém pedir.
        await using var newAgent = await app.ConnectAsync(second);
        var connected = (await reader.NextAsync())!;
        connected.EventType.Should().Be("tv.state");
        connected.Data!.Value.GetProperty("agentOnline").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task Presence_AfterARestart_IsStillRecognisedForTheSavedComputer_EvenWithNothingReadYet()
    {
        await using var app = await TvApp.StartAsync(postgres, new TvAppOptions { WithoutTv = true });
        using var authenticator = await ConfirmedOwnerAsync(app);
        (await BindAsync(app, new { agentSlug = TvApp.AgentSlug })).Dispose();

        var ticket = await app.StreamTicketAsync();
        using var stream = await app.OpenEventsAsync(ticket);
        using var reader = new SseReader(await stream.Content.ReadAsStreamAsync(Ct));
        (await reader.NextAsync())!.EventType.Should().Be("tv.state");
        (await reader.NextAsync())!.EventType.Should().Be("tv.shortcuts");

        // Como se a API tivesse acabado de subir: nenhum valor em memória, o computador conecta antes de qualquer leitura.
        app.Services.GetRequiredService<ITvAgentResolver>().Invalidate();
        await using var agent = await app.ConnectAsync();

        var connected = (await reader.NextAsync())!;
        connected.EventType.Should().Be("tv.state");
        connected.Data!.Value.GetProperty("agentOnline").GetBoolean().Should().BeTrue();
    }

    [Fact]
    public async Task TheSavedValue_SurvivesTheCache_AndAnOutsideChangeIsShownAtOnce()
    {
        await using var app = await TvApp.StartAsync(postgres);
        using var authenticator = await ConfirmedOwnerAsync(app);
        var second = await app.PairAsync("PC Novo");
        await using var newAgent = await app.ConnectAsync(second);
        await TvApp.WaitUntilAsync(() => app.Presence.Get(second.Slug)?.Connected == true, "computador novo conectado");
        (await BindAsync(app, new { agentSlug = second.Slug })).Dispose();

        // Passado o prazo do cache, o valor é lido de novo do banco e continua sendo o salvo.
        app.Time.Advance(TimeSpan.FromSeconds(31));
        (await GetConfigAsync(app)).GetProperty("agentSlug").GetString().Should().Be(second.Slug);

        // Uma mudança feita por fora (outra instância): a tela mostra a linha que a conta vê, não o valor do cache.
        await app.ExecuteSqlAsync($"UPDATE tv.tvs SET agent_slug = '{TvApp.AgentSlug}'");
        (await GetConfigAsync(app)).GetProperty("agentSlug").GetString().Should().Be(TvApp.AgentSlug);
    }

    [Fact]
    public async Task WhenTheBoundComputerIsRevoked_CommandsFailAsOffline_AndTheConfigSaysRevoked()
    {
        await using var app = await TvApp.StartAsync(postgres);
        await using var agent = await app.ConnectAndWaitAsync();
        using (var revoke = await app.PostAsync($"/api/v1/devices/agents/{app.Agent.Id}/revoke"))
        {
            revoke.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        // Revogar fecha a sessão do computador; esperar o fechamento deixa o agente falso sem nada pendente ao sair.
        await Within(agent.WaitForCloseAsync());
        await TvApp.WaitUntilAsync(() => app.Presence.Get(TvApp.AgentSlug)?.Connected == false, "agente caiu");
        app.PassReconnectGrace();
        using var key = await app.PostAsync("/api/v1/tv/keys", new { key = "HOME" });

        key.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await GetConfigAsync(app)).GetProperty("agentStatus").GetString().Should().Be("revoked");
    }
}
