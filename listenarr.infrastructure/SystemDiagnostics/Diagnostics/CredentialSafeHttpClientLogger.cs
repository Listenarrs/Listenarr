/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
using Microsoft.Extensions.Http.Logging;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.SystemDiagnostics.Diagnostics;

// The factory's logger measures the existing pipeline without adding a new transport,
// changing request semantics or reading content. A second Trace instance measures attempts.
internal sealed class CredentialSafeHttpClientLogger(
    ILogger<CredentialSafeHttpClientLogger> logger, bool transportAttempt = false) : IHttpClientLogger
{
    private LogLevel Level => transportAttempt ? LogLevel.Trace : LogLevel.Debug;
    private string Stage => transportAttempt ? "Transport" : "Pipeline";

    private sealed record RequestContext(string Method, string Operation, string Destination);

    public object? LogRequestStart(HttpRequestMessage request)
    {
        if (!logger.IsEnabled(Level)) return null;

        var method = request.Method.Method switch
        {
            "GET" => "GET",
            "POST" => "POST",
            "PUT" => "PUT",
            "PATCH" => "PATCH",
            "DELETE" => "DELETE",
            "HEAD" => "HEAD",
            "OPTIONS" => "OPTIONS",
            _ => "OTHER"
        };

        // A transport cannot infer which parts of an arbitrary configured authority are
        // credentials. Use only explicitly projected source context; otherwise omit it.
        request.Options.TryGetValue(HttpDiagnosticContext.Key, out var diagnostic);
        var context = new RequestContext(method, diagnostic?.Operation ?? "Unclassified",
            diagnostic?.Destination ?? "[destination omitted]");
        logger.Log(Level, "HTTP {Stage} started: {Method} Operation={Operation} Destination={Destination}",
            Stage, context.Method, context.Operation, context.Destination);
        return context;
    }

    public void LogRequestStop(object? context, HttpRequestMessage request, HttpResponseMessage response, TimeSpan elapsed)
    {
        if (context is not RequestContext details) return;
        logger.Log(Level, "HTTP {Stage} completed: {Method} Operation={Operation} Destination={Destination} Status={StatusCode} DurationMs={DurationMs}",
            Stage, details.Method, details.Operation, details.Destination, (int)response.StatusCode, elapsed.TotalMilliseconds);
    }

    public void LogRequestFailed(object? context, HttpRequestMessage request, HttpResponseMessage? response, Exception exception, TimeSpan elapsed)
    {
        if (context is not RequestContext details) return;
        var failure = ExceptionLogDiagnostics.Describe(exception, transportAttempt ? null :
            [typeof(CredentialSafeHttpClientLogger).Assembly, typeof(ExceptionLogDiagnostics).Assembly]);
        logger.Log(Level, "HTTP {Stage} failed: {Method} Operation={Operation} Destination={Destination} ExceptionType={ExceptionType} Cancelled={Cancelled} Status={StatusCode} HttpError={HttpError} SocketError={SocketError} DurationMs={DurationMs}",
            Stage, details.Method, details.Operation, details.Destination, failure.Type, failure.Cancelled,
            (int?)response?.StatusCode ?? failure.HttpStatus, failure.HttpError, failure.SocketError, elapsed.TotalMilliseconds);
        if (failure.ApplicationFrames != null)
            logger.Log(Level, "HTTP failure application frames: {Frames}", failure.ApplicationFrames);
    }
}

// Only these code-owned operation identifiers may reach the HTTP diagnostic context.
internal enum HttpDiagnosticOperation
{
    NotificationDelivery,
    IndexerSearch,
    SabnzbdAddFile,
    SabnzbdQueue,
    TransmissionTorrentAdd,
    TransmissionTorrentGet,
    TransmissionTorrentRemove,
    TransmissionSessionGet,
    TransmissionOther,
    MamSearch,
    MamDetails,
    MamConnectionTest,
    MamTorrentDownload,
    DirectDownload,
    NzbDownload,
    ImageDownload,
    CoverProbe
}

// Instances cannot be constructed from arbitrary preformatted strings. The URL is
// projected once with operation-local credentials; those credentials are not retained.
internal sealed class HttpDiagnosticContext
{
    internal static readonly HttpRequestOptionsKey<HttpDiagnosticContext> Key = new("Listenarr.SafeHttpDiagnostics");

    private HttpDiagnosticContext(string operation, string destination)
    {
        Operation = operation;
        Destination = destination;
    }

    internal string Operation { get; }
    internal string Destination { get; }

    internal static HttpDiagnosticContext Create(HttpDiagnosticOperation operation, string? url,
        IEnumerable<string?>? secrets = null)
    {
        (string name, DiagnosticHttpRoute? route) = operation switch
        {
            HttpDiagnosticOperation.IndexerSearch => ("Indexer.Search", DiagnosticHttpRoute.IndexerApi),
            HttpDiagnosticOperation.SabnzbdAddFile => ("SABnzbd.AddFile", DiagnosticHttpRoute.SabnzbdApi),
            HttpDiagnosticOperation.SabnzbdQueue => ("SABnzbd.Queue", DiagnosticHttpRoute.SabnzbdApi),
            HttpDiagnosticOperation.TransmissionTorrentAdd => ("Transmission.torrent-add", DiagnosticHttpRoute.TransmissionRpc),
            HttpDiagnosticOperation.TransmissionTorrentGet => ("Transmission.torrent-get", DiagnosticHttpRoute.TransmissionRpc),
            HttpDiagnosticOperation.TransmissionTorrentRemove => ("Transmission.torrent-remove", DiagnosticHttpRoute.TransmissionRpc),
            HttpDiagnosticOperation.TransmissionSessionGet => ("Transmission.session-get", DiagnosticHttpRoute.TransmissionRpc),
            HttpDiagnosticOperation.TransmissionOther => ("Transmission.unclassified", DiagnosticHttpRoute.TransmissionRpc),
            HttpDiagnosticOperation.MamSearch => ("MyAnonamouse.Search", DiagnosticHttpRoute.MamSearch),
            HttpDiagnosticOperation.MamDetails => ("MyAnonamouse.Details", DiagnosticHttpRoute.MamDetails),
            HttpDiagnosticOperation.MamConnectionTest => ("MyAnonamouse.ConnectionTest", DiagnosticHttpRoute.MamSearch),
            HttpDiagnosticOperation.MamTorrentDownload => ("MyAnonamouse.TorrentDownload", null),
            HttpDiagnosticOperation.DirectDownload => ("Direct.Download", null),
            HttpDiagnosticOperation.NzbDownload => ("NZB.Download", null),
            HttpDiagnosticOperation.ImageDownload => ("Image.Download", null),
            HttpDiagnosticOperation.CoverProbe => ("Image.Probe", null),
            _ => ("Unclassified", (DiagnosticHttpRoute?)null)
        };

        if (operation == HttpDiagnosticOperation.NotificationDelivery)
            return new("Notification.Deliver", LogRedaction.SanitizeWebhookUrl(url, secrets));

        // Capability URLs (signed images, direct files, torrent downloads) can also
        // carry unknown credentials in the authority. Report the operation, not the URL.
        return new(name, route.HasValue
            ? LogRedaction.SanitizeEndpointUrl(url, route.Value, secrets)
            : "[destination omitted]");
    }

    internal static HttpDiagnosticContext ForDeluge(string method, string url, IEnumerable<string?> secrets)
    {
        var operation = method switch
        {
            "auth.login" or "web.connected" or "web.get_hosts" or "web.connect" or
            "web.update_ui" or "core.get_enabled_plugins" or "core.add_torrent_file" or
            "core.add_torrent_magnet" or "core.remove_torrent" or
            "label.add" or "label.get_labels" or "label.set_torrent" => method,
            _ => "unclassified"
        };
        return new("Deluge." + operation, LogRedaction.SanitizeEndpointUrl(url, DiagnosticHttpRoute.DelugeRpc, secrets));
    }

    internal static HttpDiagnosticContext ForNzbget(string method, string url, IEnumerable<string?> secrets)
    {
        var operation = method switch
        {
            "append" or "version" or "config" or "history" or "listgroups" or "status" or "editqueue" => method,
            _ => "unclassified"
        };
        return new("NZBGet." + operation, LogRedaction.SanitizeEndpointUrl(url, DiagnosticHttpRoute.NzbgetRpc, secrets));
    }

    internal static HttpDiagnosticContext ForQbittorrent(DiagnosticHttpRoute route, string url, IEnumerable<string?> secrets)
    {
        var operation = route switch
        {
            DiagnosticHttpRoute.QbittorrentLogin => "Login",
            DiagnosticHttpRoute.QbittorrentAdd => "Add",
            DiagnosticHttpRoute.QbittorrentVersion => "Version",
            DiagnosticHttpRoute.QbittorrentInfo => "Info",
            DiagnosticHttpRoute.QbittorrentFiles => "Files",
            DiagnosticHttpRoute.QbittorrentProperties => "Properties",
            DiagnosticHttpRoute.QbittorrentPreferences => "Preferences",
            DiagnosticHttpRoute.QbittorrentDelete => "Delete",
            DiagnosticHttpRoute.QbittorrentSetCategory => "SetCategory",
            DiagnosticHttpRoute.QbittorrentForceStart => "ForceStart",
            DiagnosticHttpRoute.QbittorrentAddTrackers => "AddTrackers",
            _ => "Unclassified"
        };
        return new("qBittorrent." + operation, LogRedaction.SanitizeEndpointUrl(url, route, secrets));
    }

    internal static HttpDiagnosticContext ForSabnzbd(string mode, string url, IEnumerable<string?> secrets)
    {
        var operation = mode switch
        {
            "version" or "get_cats" or "queue" or "history" or "queue.delete" or "history.delete" => mode,
            _ => "unclassified"
        };
        return new("SABnzbd." + operation, LogRedaction.SanitizeEndpointUrl(url, DiagnosticHttpRoute.SabnzbdApi, secrets));
    }

    // The original GET/POST calls used the default buffered completion option.
    // This helper keeps that behavior, does not inspect content, and leaves ownership
    // of caller-provided content with its caller.
    internal async Task<HttpResponseMessage> SendAsync(HttpClient client, HttpMethod method,
        string url, CancellationToken cancellationToken, HttpContent? content = null)
    {
        using var request = new HttpRequestMessage(method, url) { Content = content };
        try
        {
            Apply(request);
            return await client.SendAsync(request, cancellationToken);
        }
        finally
        {
            // The helper owns the request; the caller owns the content and response.
            request.Content = null;
        }
    }

    internal static Task<HttpResponseMessage> SendQbittorrentAsync(HttpClient http, HttpMethod method,
        string url, DiagnosticHttpRoute route, DownloadClientConfiguration client,
        CancellationToken cancellationToken, HttpContent? content = null) =>
        ForQbittorrent(route, url, [client.Username, client.Password])
            .SendAsync(http, method, url, cancellationToken, content);

    internal static Task<HttpResponseMessage> GetSabnzbdAsync(HttpClient http, string url,
        string mode, string? apiKey, CancellationToken cancellationToken) =>
        ForSabnzbd(mode, url, [apiKey]).SendAsync(http, HttpMethod.Get, url, cancellationToken);

    internal void Apply(HttpRequestMessage request) => request.Options.Set(Key, this);
}
