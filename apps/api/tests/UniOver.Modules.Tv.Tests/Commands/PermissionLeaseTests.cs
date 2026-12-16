using System.Text.Json;
using AwesomeAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using UniOver.Modules.Tv.Adapters;
using UniOver.Modules.Tv.Domain;
using UniOver.Modules.Tv.Features.Commands;
using UniOver.Modules.Tv.Ports;

namespace UniOver.Modules.Tv.Tests.Commands;

/// <summary>O aviso da tela de espera: a mensagem, o prazo configurado e o erro que o agente devolve sem ela.</summary>
public class PermissionLeaseTests
{
    [Fact]
    public void TheMessage_CarriesTheLeaseIdAndTheSeconds()
    {
        var leaseId = Guid.NewGuid();

        var message = TvMessages.PermissionLease(leaseId, 15);

        message.Type.Should().Be("tv.permission.lease.v1");
        message.Body.GetProperty("leaseId").GetGuid().Should().Be(leaseId);
        message.Body.GetProperty("seconds").GetInt32().Should().Be(15);
        message.Body.EnumerateObject().Should().HaveCount(2);
        TvMessages.PermissionLease(leaseId, 0).Body.GetProperty("seconds").GetInt32().Should().Be(0);
    }

    [Fact]
    public void TheDefaultSeconds_AreFifteen_AndTheLimitsAreFiveToOneHundredTwenty()
    {
        new TvModuleOptions().PermissionLeaseSeconds.Should().Be(15);
        TvModuleOptions.IsValid(new TvModuleOptions()).Should().BeTrue();
        TvModuleOptions.IsValid(new TvModuleOptions { PermissionLeaseSeconds = 5 }).Should().BeTrue();
        TvModuleOptions.IsValid(new TvModuleOptions { PermissionLeaseSeconds = 120 }).Should().BeTrue();
        TvModuleOptions.IsValid(new TvModuleOptions { PermissionLeaseSeconds = 4 }).Should().BeFalse();
        TvModuleOptions.IsValid(new TvModuleOptions { PermissionLeaseSeconds = 121 }).Should().BeFalse();
    }

    [Fact]
    public void TheCapability_HasTheContractName()
    {
        TvCapabilities.PermissionLeaseV1.Should().Be("tv.permission.lease.v1");
    }

    [Fact]
    public async Task ARefusalForTheMissingWaitingScreen_CarriesTheCodeAndAClearDetail()
    {
        var outcome = TvSendOutcome.Failed(TvSendStatus.CommandFailed, TvAgentCodes.PermissionScreenRequired);

        var problem = await Render(TvProblems.Fail(outcome));

        problem.GetProperty("status").GetInt32().Should().Be(502);
        problem.GetProperty("agentError").GetString().Should().Be("permission_screen_required");
        problem.GetProperty("detail").GetString().Should().Be(TvProblems.PermissionScreenRequiredDetail);
    }

    [Fact]
    public async Task AnyOtherCode_HasNoDetail()
    {
        var problem = await Render(TvProblems.Fail(TvSendOutcome.Failed(TvSendStatus.CommandFailed, "tv_unreachable")));

        problem.TryGetProperty("detail", out _).Should().BeFalse();
    }

    private static async Task<JsonElement> Render(IResult result)
    {
        var context = new DefaultHttpContext { RequestServices = new ServiceCollection().AddLogging().AddProblemDetails().BuildServiceProvider() };
        context.Response.Body = new MemoryStream();
        await result.ExecuteAsync(context);
        context.Response.Body.Position = 0;
        return JsonDocument.Parse(context.Response.Body).RootElement.Clone();
    }
}
