/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
namespace Listenarr.Application.Security.Redaction;

/// <summary>
/// A projection of exception metadata. Never carries the original exception, its message,
/// data dictionary, source file paths, or arbitrary remote error text.
/// </summary>
public sealed record SafeExceptionDetails(
    string Type,
    int? HttpStatus,
    string? HttpError,
    int? SocketError,
    long? Line,
    long? Position,
    bool Cancelled,
    string? ApplicationFrames);

public static class ExceptionLogDiagnostics
{
    public static SafeExceptionDetails Describe(Exception exception, IReadOnlyCollection<System.Reflection.Assembly>? frameAssemblies = null)
    {
        int? httpStatus = null;
        string? httpError = null;
        int? socketError = null;
        long? line = null;
        long? position = null;
        var cancelled = false;

        // A bounded walk avoids serializing arbitrary nested exceptions or their Data.
        var depth = 0;
        for (Exception? current = exception; current != null && depth < 8; current = current.InnerException, depth++)
        {
            switch (current)
            {
                case HttpRequestException http:
                    httpStatus ??= (int?)http.StatusCode;
                    httpError ??= http.HttpRequestError.ToString();
                    break;
                case System.Net.Sockets.SocketException socket:
                    socketError ??= (int)socket.SocketErrorCode;
                    break;
                case System.Text.Json.JsonException json:
                    line ??= json.LineNumber;
                    position ??= json.BytePositionInLine;
                    break;
                case System.Xml.XmlException xml:
                    line ??= xml.LineNumber;
                    position ??= xml.LinePosition;
                    break;
                case OperationCanceledException:
                    cancelled = true;
                    break;
            }
        }

        return new(exception.GetType().Name, httpStatus, httpError, socketError, line,
            position, cancelled, frameAssemblies is { Count: > 0 } ? GetApplicationFrames(exception, frameAssemblies) : null);
    }

    private static string? GetApplicationFrames(Exception exception, IReadOnlyCollection<System.Reflection.Assembly> frameAssemblies)
    {
        try
        {
            // Do not call Exception.ToString() or use StackTrace's formatted output.
            // Only source-code-owned type and method identifiers are retained.
            var frames = new System.Diagnostics.StackTrace(exception, false).GetFrames();
            var names = frames.Select(frame => frame.GetMethod())
                .Where(method => method?.DeclaringType is { } declaringType && frameAssemblies.Contains(declaringType.Assembly))
                .Take(8)
                .Select(method => method!.DeclaringType!.FullName + "." + method.Name);
            var result = string.Join(" > ", names);
            return result.Length == 0 ? null : result;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException && ex is not StackOverflowException)
        {
            return null;
        }
    }
}
