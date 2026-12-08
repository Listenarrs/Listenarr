namespace Listenarr.Application.Downloads.Common;

/// <summary>Derived exclusively from registered adapters; the catalog owns no adapter lifetimes.</summary>
public sealed class DownloadClientCatalog : IDownloadClientCatalog
{
    private readonly Dictionary<string, DownloadClientDefinition> _byType;
    public IReadOnlyList<DownloadClientDefinition> Definitions { get; }

    public DownloadClientCatalog(IEnumerable<IDownloadClientAdapter> adapters)
    {
        var definitions = adapters.Select(adapter =>
        {
            var definition = adapter.Definition;
            if (!string.Equals(definition.Id, adapter.ClientType, StringComparison.OrdinalIgnoreCase) ||
                !definition.Protocols.Order().SequenceEqual(adapter.Protocols.Order()))
                throw new InvalidOperationException($"Definition does not match adapter '{adapter.ClientType}'.");
            var fields = definition.SettingsFields;
            if (fields.Select(f => f.Key).Distinct(StringComparer.Ordinal).Count() != fields.Count ||
                fields.Any(f => string.IsNullOrWhiteSpace(f.Key) ||
                    f.Type is not ("text" or "password" or "boolean" or "select") ||
                    f.Location is not ("settings" or "configuration") ||
                    (f.Location == "configuration" && f.Key is not ("username" or "password")) ||
                    (f.Type == "password" && f.DefaultValue != null)))
                throw new InvalidOperationException($"Invalid settings schema for '{adapter.ClientType}'.");
            return definition;
        }).ToArray();
        _byType = definitions.ToDictionary(d => d.Id, StringComparer.OrdinalIgnoreCase);
        Definitions = Array.AsReadOnly(definitions
            .OrderBy(d => d.Protocols.Contains(DownloadProtocol.Torrent) ? 0 : 1)
            .ThenBy(d => d.SelectionOrder).ToArray());
    }

    public bool Supports(string? clientType, DownloadProtocol protocol) =>
        clientType != null && _byType.TryGetValue(clientType, out var definition) && definition.Protocols.Contains(protocol);

    public DownloadClientConfiguration? Select(IEnumerable<DownloadClientConfiguration> clients, DownloadProtocol protocol) =>
        clients.Where(c => c.IsEnabled && Supports(c.Type, protocol))
            .OrderBy(c => _byType[c.Type].SelectionOrder).FirstOrDefault();

    public IReadOnlyList<string> Validate(DownloadClientConfiguration configuration, bool requireName = true)
    {
        var errors = new List<string>();
        if (string.IsNullOrWhiteSpace(configuration.Type) || !_byType.TryGetValue(configuration.Type, out var definition))
            return ["Unknown download client type."];
        if (requireName && string.IsNullOrWhiteSpace(configuration.Name)) errors.Add("Name is required.");
        if (string.IsNullOrWhiteSpace(configuration.Host)) errors.Add("Host is required.");
        // Existing URI builders use nonpositive ports to retain the host's port or the scheme default.
        if (configuration.Port > 65535) errors.Add("Port must not exceed 65535.");
        var settings = configuration.Settings;
        foreach (var field in definition.SettingsFields)
        {
            object? value = field.Location == "configuration"
                ? field.Key == "username" ? configuration.Username : configuration.Password
                : settings.GetValueOrDefault(field.Key);
            var text = value?.ToString();
            if (string.IsNullOrEmpty(text))
            {
                if (field.Required) errors.Add($"{field.Label} is required.");
                continue;
            }
            if (field.Type == "boolean" && !bool.TryParse(text, out _))
                errors.Add($"{field.Label} must be a boolean.");
            if (field.Options is { Count: > 0 } && !field.AllowUnlistedValues &&
                !field.Options.Any(o => string.Equals(o.Value, text, StringComparison.OrdinalIgnoreCase) ||
                    o.Aliases?.Contains(text, StringComparer.OrdinalIgnoreCase) == true))
                errors.Add($"{field.Label} has an invalid value.");
        }
        return errors;
    }
}
