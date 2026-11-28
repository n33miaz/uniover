using System.Collections.ObjectModel;
using System.Diagnostics;
using Microsoft.Extensions.Logging;

namespace UniOver.BuildingBlocks.Web;

internal sealed class RequestLoggingScopeProvider : IExternalScopeProvider
{
    private readonly LoggerExternalScopeProvider _scopes = new();

    public IDisposable Push(object? state)
    {
        // O escopo de hospedagem inclui o caminho tanto nos campos quanto no texto de ToString().
        if (state is IEnumerable<KeyValuePair<string, object?>> properties && properties.Any(IsRequestPath))
        {
            state = new LogScope([.. properties.Where(property => !IsRequestPath(property))]);
        }

        return _scopes.Push(state);
    }

    public void ForEachScope<TState>(Action<object?, TState> callback, TState state)
    {
        ArgumentNullException.ThrowIfNull(callback);

        // Mantém os identificadores de atividade que o provedor padrão do Host acrescenta aos escopos.
        if (Activity.Current is { } activity)
        {
            var isW3C = activity.IdFormat == ActivityIdFormat.W3C;
            callback(new LogScope([
                new("SpanId", isW3C ? activity.SpanId : activity.Id),
                new("TraceId", isW3C ? activity.TraceId : activity.RootId),
                new("ParentId", isW3C ? activity.ParentSpanId : activity.ParentId),
            ]), state);
        }

        _scopes.ForEachScope(callback, state);
    }

    private static bool IsRequestPath(KeyValuePair<string, object?> property) =>
        string.Equals(property.Key, "RequestPath", StringComparison.Ordinal);

    private sealed class LogScope(IList<KeyValuePair<string, object?>> properties)
        : ReadOnlyCollection<KeyValuePair<string, object?>>(properties)
    {
        public override string ToString() => string.Join(", ", this.Select(property => $"{property.Key}:{property.Value}"));
    }
}
