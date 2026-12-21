/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
namespace Listenarr.Infrastructure.Library.Scanning;

public partial class UnmatchedScanProcessor
{
    internal static List<string> GetKnownNarrators(
        IEnumerable<string> files,
        IReadOnlyDictionary<string, PathParsedMetadata>? metadata,
        string? representativeNarrator)
    {
        var narrators = new List<string>();
        if (!string.IsNullOrWhiteSpace(representativeNarrator)) narrators.Add(representativeNarrator.Trim());
        if (metadata != null)
        {
            narrators.AddRange(files
                .Select(file => metadata.TryGetValue(file, out var info) ? info.Narrator : null)
                .Where(narrator => !string.IsNullOrWhiteSpace(narrator))
                .Select(narrator => narrator!.Trim()));
        }
        return narrators.Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    }

    internal static double? GetCompleteDurationSeconds(
        IReadOnlyCollection<string> files,
        IReadOnlyDictionary<string, PathParsedMetadata>? metadata)
    {
        if (files.Count == 0 || metadata == null) return null;
        var total = 0d;
        foreach (var file in files)
        {
            if (!metadata.TryGetValue(file, out var info)
                || info.DurationSeconds is not { } seconds
                || !double.IsFinite(seconds)
                || seconds <= 0)
            {
                return null;
            }
            total += seconds;
            if (!double.IsFinite(total)) return null;
        }
        return total;
    }
}
