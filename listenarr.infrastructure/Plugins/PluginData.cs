/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Text.Json;
using Listenarr.Application.Plugins.Contracts;

namespace Listenarr.Infrastructure.Plugins;

internal static class PluginData
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        AllowDuplicateProperties = false,
        MaxDepth = 16
    };

    public static bool IsVersion(string? version)
        => version is { Length: > 0 and <= 64 }
            && version.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or '+');

    public static async Task<T> ReadJsonAsync<T>(Stream source, CancellationToken ct) where T : class
    {
        if (source.Length > 1024 * 1024)
        {
            throw new PluginException("Plugin metadata exceeds the size limit.");
        }

        try
        {
            return await JsonSerializer.DeserializeAsync<T>(source, Json, ct)
                ?? throw new PluginException("Missing plugin metadata.");
        }
        catch (JsonException)
        {
            throw new PluginException("Invalid plugin metadata.");
        }
    }

    public static async Task<long> CopyBoundedAsync(Stream source, Stream destination, long limit, CancellationToken ct)
    {
        var buffer = new byte[81920];
        long total = 0;
        int read;
        while ((read = await source.ReadAsync(buffer, ct)) != 0)
        {
            if (read > limit - total)
            {
                throw new PluginException("Plugin content exceeds the size limit.");
            }

            await destination.WriteAsync(buffer.AsMemory(0, read), ct);
            total += read;
        }

        return total;
    }
}
