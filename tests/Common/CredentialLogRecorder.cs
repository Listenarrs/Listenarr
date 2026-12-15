namespace Listenarr.Tests.Common;

internal sealed class CredentialLogRecorder<T> : ILogger<T>
{
    public List<string> Lines { get; } = [];
    public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
    public bool IsEnabled(LogLevel level) => true;
    public void Log<TState>(LogLevel level, EventId id, TState state, Exception? exception,
        Func<TState, Exception?, string> formatter)
    {
        Lines.Add(formatter(state, exception));
        if (exception != null) Lines.Add(exception.ToString());
        if (state is IEnumerable<KeyValuePair<string, object?>> fields)
            Lines.AddRange(fields.Select(field => field.Value?.ToString() ?? string.Empty));
    }
    public void AssertNoCredentials(params string[] credentials)
    {
        Assert.NotEmpty(Lines);
        var combined = string.Join("\n", Lines);
        foreach (var credential in credentials)
        {
            Assert.DoesNotContain(credential, combined, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain(Uri.EscapeDataString(credential), combined, StringComparison.OrdinalIgnoreCase);
        }
    }
}
