namespace Listenarr.Application.Downloads.Contracts;

/// <summary>Public, value-only settings metadata. Never put credentials or movement permissions here.</summary>
public sealed record DownloadClientDefinition(
    string Id,
    string DisplayName,
    IReadOnlyList<DownloadProtocol> Protocols,
    int DefaultPort = 8080,
    int SelectionOrder = 100,
    string PortHelp = "Port the download client is listening on.",
    [property: System.Text.Json.Serialization.JsonIgnore] IReadOnlyList<DownloadClientSettingField>? Fields = null)
{
    public IReadOnlyList<DownloadClientSettingField> SettingsFields => Fields ?? [];
}

public sealed record DownloadClientSettingOption(string Value, string Label, IReadOnlyList<string>? Aliases = null);

/// <summary>Location is either settings (the saved dictionary) or configuration (username/password).</summary>
public sealed record DownloadClientSettingField(
    string Key,
    string Label,
    string Group,
    string Type = "text",
    object? DefaultValue = null,
    string Location = "settings",
    bool Required = false,
    string Help = "",
    string Placeholder = "",
    IReadOnlyList<DownloadClientSettingOption>? Options = null,
    bool AllowUnlistedValues = false,
    bool Trim = false);

public interface IDownloadClientCatalog
{
    IReadOnlyList<DownloadClientDefinition> Definitions { get; }
    bool Supports(string? clientType, DownloadProtocol protocol);
    DownloadClientConfiguration? Select(IEnumerable<DownloadClientConfiguration> clients, DownloadProtocol protocol);
    IReadOnlyList<string> Validate(DownloadClientConfiguration configuration, bool requireName = true);
}
