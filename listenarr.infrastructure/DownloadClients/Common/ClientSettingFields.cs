namespace Listenarr.Infrastructure.DownloadClients.Common;

internal static class ClientSettingFields
{
    public static DownloadClientSettingField Username => new("username", "Username", "Authentication", Location: "configuration", Placeholder: "admin");
    public static DownloadClientSettingField Password => new("password", "Password", "Authentication", "password", Location: "configuration");
    public static DownloadClientSettingField Category(string help = "Adding a category specific to Listenarr avoids conflicts with unrelated downloads.", string value = "") =>
        new("category", "Category", "Category & Tags", DefaultValue: value, Help: help, Placeholder: "e.g., audiobooks");
    public static DownloadClientSettingField Tags => new("tags", "Tags", "Category & Tags", Help: "Only use this download client for series with at least one matching tag. Leave blank to use with all series.");
    public static DownloadClientSettingField UrlBase(string placeholder, string help) => new("urlBase", "URL Base", "Basic", Help: help, Placeholder: placeholder);
    public static DownloadClientSettingField Choice(string key, string label, string group, string help, params (string Value, string Label)[] options) =>
        new(key, label, group, "select", "default", Help: help, Options: options.Select(o => new DownloadClientSettingOption(o.Value, o.Label)).ToArray());
    public static DownloadClientSettingField Priority => new("recentPriority", "Priority", "Priority", "select", "default",
        Help: "Priority to give a download when it is sent to the client. Default leaves the priority to SABnzbd's category; NZBGet is always sent Normal.",
        Options: [new("default", "Default"), new("low", "Low"), new("normal", "Normal", ["first", "last"]), new("high", "High"), new("force", "Very High")],
        AllowUnlistedValues: true);
}
