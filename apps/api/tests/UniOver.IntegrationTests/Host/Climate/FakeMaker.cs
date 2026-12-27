using System.Collections.Concurrent;
using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace UniOver.IntegrationTests.Host.Climate;

/// <summary>Uma chamada que a nuvem de mentira recebeu, com os cabeçalhos que importam.</summary>
internal sealed record MakerCall(string Method, Uri Address, IReadOnlyDictionary<string, string> Headers, string? Body)
{
    public string Path => Address.AbsolutePath;
}

/// <summary>A nuvem do fabricante em memória, no formato que o SDK oficial lê. Nenhuma chamada sai da máquina.</summary>
internal sealed class FakeMaker : HttpMessageHandler
{
    public const string LivingId = "FAKE-LIVING-0001";
    public const string BedroomId = "FAKE-BEDROOM-0002";

    private readonly Dictionary<string, (string Alias, JsonNode Profile, JsonObject State)> _units = new()
    {
        [LivingId] = ("Sala", Profile("""["COOL", "HEAT", "AIR_DRY", "AIR_CLEAN"]""", """["LOW", "MID", "HIGH", "AUTO"]""", timer: true), State("COOL", "MID", 23)),
        [BedroomId] = ("Quarto", Profile("""["COOL", "FAN"]""", """["LOW", "HIGH"]""", timer: false), State("COOL", "LOW", 21)),
    };

    public ConcurrentQueue<MakerCall> Calls { get; } = new();

    /// <summary>Deixa na conta só este aparelho, com o perfil (as propriedades) e o estado que o teste escreveu.</summary>
    public static FakeMaker With(string alias, string properties, string state)
    {
        var maker = new FakeMaker();
        maker._units.Clear();
        maker._units["FAKE-UNIT-0003"] = (alias, new JsonObject { ["property"] = JsonNode.Parse(properties) }, JsonNode.Parse(state)!.AsObject());
        return maker;
    }

    /// <summary>Responde no lugar da nuvem (nulo: a resposta normal). Recebe o caminho da chamada.</summary>
    public Func<MakerCall, HttpResponseMessage?>? Instead { get; set; }

    /// <summary>Segura a lista de aparelhos até o teste soltar, para dois pedidos se encontrarem.</summary>
    public TaskCompletionSource? HoldList { get; set; }

    /// <summary>Completa quando a lista segurada foi pedida.</summary>
    public TaskCompletionSource ListAsked { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public IEnumerable<MakerCall> Controls => Calls.Where(c => c.Path.EndsWith("/control", StringComparison.Ordinal));

    public static HttpResponseMessage Error(string code, HttpStatusCode status = HttpStatusCode.BadRequest) =>
        Json($$$"""{"messageId":"m","error":{"code":"{{{code}}}","message":"detalhe-do-fabricante"}}""", status);

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
        var call = new MakerCall(
            request.Method.Method, request.RequestUri!, request.Headers.ToDictionary(h => h.Key.ToLowerInvariant(), h => string.Join(',', h.Value)), body);
        Calls.Enqueue(call);
        if (Instead?.Invoke(call) is { } instead)
        {
            return instead;
        }

        if (call.Path == "/devices")
        {
            if (HoldList is { } hold)
            {
                ListAsked.TrySetResult();
                await hold.Task.WaitAsync(cancellationToken);
            }

            var list = new JsonArray([.. _units.Select(u => new JsonObject
            {
                ["deviceId"] = u.Key,
                ["deviceInfo"] = new JsonObject { ["deviceType"] = "DEVICE_AIR_CONDITIONER", ["alias"] = u.Value.Alias },
            })]);
            list.Add(new JsonObject
            {
                ["deviceId"] = "FAKE-WASHER",
                ["deviceInfo"] = new JsonObject { ["deviceType"] = "DEVICE_WASHER", ["alias"] = "Lavadora" },
            });
            return Ok(list);
        }

        var parts = call.Path.Split('/');
        var unit = _units[parts[2]];
        switch (parts[3])
        {
            case "profile":
                return Ok(unit.Profile.DeepClone());
            case "state":
                return Ok(unit.State.DeepClone());
            default:
                Apply(unit.State, JsonNode.Parse(body!)!.AsObject());
                return Ok(new JsonObject());
        }
    }

    private static void Apply(JsonObject state, JsonObject command)
    {
        foreach (var (resource, values) in command)
        {
            foreach (var (name, value) in values!.AsObject())
            {
                if (resource == "temperatureInUnits")
                {
                    if (name != "unit")
                    {
                        state[resource]![0]!["targetTemperature"] = value!.DeepClone();
                    }
                }
                else
                {
                    state[resource] ??= new JsonObject();
                    state[resource]![name] = value!.DeepClone();
                }
            }
        }
    }

    private static JsonNode Profile(string modes, string winds, bool timer) => JsonNode.Parse($$"""
        {
          "property": {
            "airConJobMode": { "currentJobMode": { "mode": ["r", "w"], "type": "enum", "value": { "r": {{modes}}, "w": {{modes}} } } },
            "airFlow": { "windStrength": { "mode": ["r", "w"], "type": "enum", "value": { "r": {{winds}}, "w": {{winds}} } } },
            "operation": { "airConOperationMode": { "mode": ["r", "w"], "type": "enum", "value": { "r": ["POWER_ON", "POWER_OFF"], "w": ["POWER_ON", "POWER_OFF"] } } },
            "temperatureInUnits": [
              {
                "currentTemperature": { "type": "number", "mode": ["r"] },
                "targetTemperature": { "type": "range", "mode": ["r", "w"], "value": { "w": { "max": 30, "min": 18, "step": 1 } } },
                "unit": "C"
              },
              { "targetTemperature": { "type": "range", "mode": ["r", "w"], "value": { "w": { "max": 86, "min": 64, "step": 2 } } }, "unit": "F" }
            ]
            {{(timer ? """, "timer": { "relativeHourToStop": { "mode": ["r", "w"], "type": "number" }, "relativeMinuteToStop": { "mode": ["r", "w"], "type": "number" } }""" : string.Empty)}}
          }
        }
        """)!;

    private static JsonObject State(string mode, string wind, int target) => JsonNode.Parse($$"""
        {
          "airConJobMode": { "currentJobMode": "{{mode}}" },
          "airFlow": { "windStrength": "{{wind}}" },
          "operation": { "airConOperationMode": "POWER_ON" },
          "temperatureInUnits": [
            { "currentTemperature": 25.5, "targetTemperature": {{target}}, "unit": "C" },
            { "currentTemperature": 78, "targetTemperature": 73, "unit": "F" }
          ]
        }
        """)!.AsObject();

    private static HttpResponseMessage Ok(JsonNode response) =>
        Json(new JsonObject { ["messageId"] = "m", ["response"] = response }.ToJsonString(), HttpStatusCode.OK);

    private static HttpResponseMessage Json(string json, HttpStatusCode status) =>
        new(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
}
