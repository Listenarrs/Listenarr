/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
namespace Listenarr.Infrastructure.Downloads.DirectDownload;

// Only code-owned, fixed failure reasons are safe to persist or share in logs.
internal sealed class DirectDownloadFailure(string message) : IOException(message)
{
    internal static (string Reason, SafeExceptionDetails Details) Describe(Exception exception)
    {
        var failure = ExceptionLogDiagnostics.Describe(exception);
        var reason = exception is DirectDownloadFailure
            ? exception.Message
            : failure.HttpStatus is int status ? $"HTTP {status}" : failure.Type;
        return (reason, failure);
    }
}
