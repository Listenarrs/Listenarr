/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Listenarr.Application.Plugins.Contracts;

namespace Listenarr.Api.Startup;

internal static class PluginAssets
{
    internal static readonly string InstanceId = Guid.NewGuid().ToString("N");

    public static void MapListenarrPluginAssets(this WebApplication app, IReadOnlyList<PluginFrontend> frontends)
    {
        // Snapshot only the validated entry points. Never expose the package directory,
        // and do not serve the next version's scripts until its backend has restarted.
        var assets = frontends.SelectMany(p => p.Assets.Select(asset =>
            (Path: $"/plugins/{p.Plugin.Id}/ui/{asset.Key}", p.Plugin.Version, asset.Value)))
            .ToDictionary(x => x.Path, StringComparer.Ordinal);

        app.MapGet("/plugins/manifest", (HttpContext context, IStartupConfigService config) =>
        {
            if (!CanRead(context, config))
            {
                return Results.Unauthorized();
            }

            context.Response.Headers.CacheControl = "no-store";
            context.Response.Headers["X-Listenarr-Instance"] = InstanceId;
            return Results.Json(frontends.Select(p =>
            {
                var prefix = $"{context.Request.PathBase}/plugins/{p.Plugin.Id}/ui/";
                return new
                {
                    p.Plugin.Id,
                    p.Plugin.Name,
                    p.Plugin.Version,
                    frontend = p.Frontend is null ? null : prefix + p.Frontend,
                    styles = p.Styles.Select(style => prefix + style)
                };
            }));
        });

        app.MapGet("/plugins/{id}/ui/{**asset}", (HttpContext context, IStartupConfigService config) =>
        {
            if (!CanRead(context, config))
            {
                return Results.Unauthorized();
            }

            context.Response.Headers.CacheControl = "no-store";
            var path = context.Request.Path.Value!;
            if (!assets.TryGetValue(path, out var asset))
            {
                return Results.NotFound();
            }

            // A stale page must refresh its manifest instead of mixing releases across a restart.
            var query = context.Request.Query;
            if (query["instance"].Count != 1 || query["instance"][0] != InstanceId
                || query["v"].Count != 1 || query["v"][0] != asset.Version)
            {
                return Results.Conflict();
            }

            context.Response.Headers.XContentTypeOptions = "nosniff";
            var contentType = path.EndsWith(".css", StringComparison.OrdinalIgnoreCase)
                ? "text/css" : "text/javascript";
            return Results.Bytes(asset.Value, contentType);
        });
    }

    private static bool CanRead(HttpContext context, IStartupConfigService config)
        => !config.IsAuthenticationRequired() || context.User.Identity?.IsAuthenticated == true;
}
