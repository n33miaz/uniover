using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using System.Web;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>O consumo na nuvem do fabricante em memória, no formato de <c>thinq_api.py</c>. O resto continua com o <see cref="FakeMaker"/>.</summary>
internal sealed class FakeEnergy
{
    /// <summary>Quanto cada aparelho gastou em cada dia; um dia sem linha não existe na resposta.</summary>
    public ConcurrentDictionary<(string MakerId, DateOnly Day), decimal> Wh { get; } = new();

    /// <summary>Os aparelhos cujo perfil de consumo não lista <c>energyUsage</c>.</summary>
    public HashSet<string> WithoutEnergy { get; } = [];

    /// <summary>Responde no lugar do consumo (nulo: a resposta normal).</summary>
    public Func<MakerCall, HttpResponseMessage?>? Instead { get; set; }

    /// <summary>Só as chamadas de consumo, na forma <c>perfil</c> ou <c>de-até</c>, por aparelho.</summary>
    public ConcurrentQueue<(string MakerId, string What)> Asked { get; } = new();

    public FakeMaker Maker { get; } = new();

    public FakeEnergy() => Maker.Instead = Answer;

    public IEnumerable<string> AskedOf(string makerId) => Asked.Where(a => a.MakerId == makerId).Select(a => a.What);

    private HttpResponseMessage? Answer(MakerCall call)
    {
        var parts = call.Path.Split('/');
        if (parts is not ["", "devices", "energy", var makerId, var action])
        {
            return null;
        }

        var query = HttpUtility.ParseQueryString(call.Address.Query);
        Asked.Enqueue((makerId, action == "profile" ? "perfil" : $"{query["startDate"]}-{query["endDate"]}"));
        if (Instead?.Invoke(call) is { } instead)
        {
            return instead;
        }

        var result = new JsonObject();
        if (!WithoutEnergy.Contains(makerId))
        {
            result["property"] = new JsonArray("energyUsage");
        }

        if (action == "usage")
        {
            if (query["property"] != "energyUsage" || query["period"] != "DAILY")
            {
                return FakeMaker.Error("1102");
            }

            var (from, until) = (Day(query["startDate"]!), Day(query["endDate"]!));
            result["dataList"] = new JsonArray([.. Wh
                .Where(w => w.Key.MakerId == makerId && w.Key.Day >= from && w.Key.Day <= until)
                .OrderBy(w => w.Key.Day)
                .Select(w => new JsonObject { ["energyUsage"] = w.Value, ["usedDate"] = w.Key.Day.ToString("yyyyMMdd", CultureInfo.InvariantCulture) })]);
        }

        return Json(new JsonObject { ["messageId"] = "m", ["response"] = new JsonObject { ["resultCode"] = "0000", ["result"] = result } });
    }

    public static HttpResponseMessage Json(JsonNode body) =>
        new(HttpStatusCode.OK) { Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json") };

    private static DateOnly Day(string text) => DateOnly.ParseExact(text, "yyyyMMdd", CultureInfo.InvariantCulture);
}
