/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
namespace Listenarr.Api.Common;

internal static class RequestLogDiagnostics
{
    internal static string Method(HttpContext context) => context.Request.Method switch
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

    // Routing templates are code-owned; path values, query strings and unmatched
    // routes can contain arbitrary credentials. Before routing, report only a category.
    internal static string Route(HttpContext context)
    {
        if (context.GetEndpoint() is RouteEndpoint { RoutePattern.RawText: { } template })
            return template;
        if (context.Request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase))
            return "API";
        if (context.Request.Path.StartsWithSegments("/hubs", StringComparison.OrdinalIgnoreCase))
            return "Realtime";
        return "Other";
    }
}
