/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Notifications.Discord;

// The manifest is compiled into this assembly, never loaded from the writable bot directory.
// A compromised or outdated child cannot register arbitrary events or choose log severity.
internal static class DiscordBotDiagnosticProtocol
{
    internal const int MaxLineLength = 1024;
    private sealed record Definition(string Level, Dictionary<string, string> Fields);

    private static readonly Dictionary<string, Definition> Definitions = LoadDefinitions();

    private static Dictionary<string, Definition> LoadDefinitions()
    {
        using var stream = typeof(DiscordBotDiagnosticProtocol).Assembly
            .GetManifestResourceStream("Listenarr.Discord.DiagnosticEvents.json")
            ?? throw new InvalidOperationException("Discord diagnostic manifest is missing.");
        return JsonSerializer.Deserialize<Dictionary<string, Definition>>(stream,
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new InvalidOperationException("Discord diagnostic manifest is invalid.");
    }

    internal static bool TryLog(string line, ILogger logger)
    {
        if (line.Length == 0 || line.Length > MaxLineLength || line[0] != '{') return false;

        try
        {
            using var document = JsonDocument.Parse(line, new JsonDocumentOptions { MaxDepth = 4 });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !HasExactKeys(root, ["version", "event", "fields"])
                || !root.TryGetProperty("version", out var version) || version.ValueKind != JsonValueKind.Number
                || !version.TryGetInt32(out var number) || number != 1
                || !root.TryGetProperty("event", out var eventId) || eventId.ValueKind != JsonValueKind.String
                || !Definitions.TryGetValue(eventId.GetString()!, out var definition)
                || !root.TryGetProperty("fields", out var fields) || fields.ValueKind != JsonValueKind.Object
                || !HasExactKeys(fields, definition.Fields.Keys))
                return false;

            var projected = new List<string>(definition.Fields.Count);
            foreach (var (name, type) in definition.Fields)
            {
                var value = fields.GetProperty(name);
                string safeValue;
                switch (type)
                {
                    case "bool" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                        safeValue = value.GetBoolean() ? "true" : "false";
                        break;
                    case "count" when value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var count) && count >= 0:
                        safeValue = count.ToString(CultureInfo.InvariantCulture);
                        break;
                    case "status" when value.ValueKind == JsonValueKind.Null:
                        safeValue = "unknown";
                        break;
                    case "status" when value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var status) && status is >= 100 and <= 599:
                        safeValue = status.ToString(CultureInfo.InvariantCulture);
                        break;
                    default:
                        return false;
                }

                projected.Add(name + "=" + safeValue);
            }

            var level = definition.Level switch
            {
                "debug" => LogLevel.Debug,
                "information" => LogLevel.Information,
                "warning" => LogLevel.Warning,
                "error" => LogLevel.Error,
                _ => LogLevel.None
            };
            if (level == LogLevel.None) return false;

            logger.Log(level, "Discord bot: {Event} {Fields}", eventId.GetString(), string.Join(" ", projected));
            return true;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or ArgumentException)
        {
            return false;
        }
    }

    private static bool HasExactKeys(JsonElement obj, IEnumerable<string> expected)
    {
        // Removing each key also rejects duplicate properties, not just unknown names.
        var keys = new HashSet<string>(expected, StringComparer.Ordinal);
        foreach (var property in obj.EnumerateObject())
        {
            if (!keys.Remove(property.Name)) return false;
        }
        return keys.Count == 0;
    }
}
