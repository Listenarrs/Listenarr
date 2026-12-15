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
        var failure = ExceptionLogDiagnostics.Describe(exception, includeFrames: !transportAttempt);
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
    TransmissionOther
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
            _ => ("Unclassified", (DiagnosticHttpRoute?)null)
        };

        if (operation == HttpDiagnosticOperation.NotificationDelivery)
            return new("Notification.Deliver", LogRedaction.SanitizeWebhookUrl(url, secrets));

        return new(name, route.HasValue
            ? LogRedaction.SanitizeEndpointUrl(url, route.Value, secrets)
            : LogRedaction.SanitizeUrl(url, secrets));
    }

    internal void Apply(HttpRequestMessage request) => request.Options.Set(Key, this);
}
