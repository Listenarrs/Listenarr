/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

namespace Listenarr.Infrastructure.DownloadClients.Nzbget;

internal static class NzbgetFailureMessageMapper
{
    public static string Map(NzbgetHistoryEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);

        return MapStatus(entry.RawStatus);
    }

    internal static string MapStatus(string? rawStatus)
    {
        var status = (rawStatus ?? string.Empty).Trim();

        if (status.StartsWith("FAILURE/MOVE", StringComparison.OrdinalIgnoreCase) ||
            status.StartsWith("FAILURE/POSTPROCESS", StringComparison.OrdinalIgnoreCase))
        {
            return "NZBGet failed during post-processing or final move. Check the NZBGet completed folder for existing files, permissions, or path conflicts.";
        }

        if (status.StartsWith("FAILURE/UNPACK", StringComparison.OrdinalIgnoreCase))
        {
            return "NZBGet failed while unpacking the download. The archive may be damaged, incomplete, password-protected, or missing parts.";
        }

        if (status.StartsWith("FAILURE/PAR", StringComparison.OrdinalIgnoreCase) ||
            status.StartsWith("FAILURE/REPAIR", StringComparison.OrdinalIgnoreCase))
        {
            return "NZBGet failed while verifying or repairing the download. The release may be incomplete or damaged.";
        }

        if (status.StartsWith("FAILURE/HEALTH", StringComparison.OrdinalIgnoreCase))
        {
            return "NZBGet marked the download failed because its health dropped below the required threshold.";
        }

        return string.Equals(status, "FAILURE/OTHER", StringComparison.OrdinalIgnoreCase)
            ? "NZBGet reported a failed download: FAILURE/OTHER"
            : "NZBGet reported a failed download. Check NZBGet for details.";
    }

    // Persist/display only code-owned categories, never the arbitrary suffix of
    // a server status. Prefix classification matches existing failure policy.
    internal static string DiagnosticStatus(string? rawStatus)
    {
        var status = (rawStatus ?? string.Empty).Trim();
        foreach (var known in FailureStatuses)
        {
            if (status.StartsWith(known, StringComparison.OrdinalIgnoreCase)) return known;
        }

        return status.ToUpperInvariant() switch
        {
            "QUEUED" or "PAUSED" or "DOWNLOADING" or "FETCHING" or "SCANNING" or "PP_QUEUED" or "PP_PROCESSING" or
            "SUCCESS" or "SUCCESS/ALL" or "SUCCESS/UNPACK" or "SUCCESS/VERIFY" or "WARNING/REPAIRABLE" or "DELETED/MANUAL" => status.ToUpperInvariant(),
            _ when status.StartsWith("FAILURE", StringComparison.OrdinalIgnoreCase) => "FAILURE/OTHER",
            _ when status.StartsWith("SUCCESS/", StringComparison.OrdinalIgnoreCase) => "SUCCESS/OTHER",
            _ when status.StartsWith("WARNING/", StringComparison.OrdinalIgnoreCase) => "WARNING/OTHER",
            _ when status.StartsWith("DELETED/", StringComparison.OrdinalIgnoreCase) => "DELETED/OTHER",
            _ => "UNKNOWN"
        };
    }

    private static readonly string[] FailureStatuses =
    [
        "FAILURE/MOVE", "FAILURE/POSTPROCESS", "FAILURE/UNPACK",
        "FAILURE/PAR", "FAILURE/REPAIR", "FAILURE/HEALTH"
    ];

    public static bool IsMoveOrPostProcessingFailure(string? rawStatus)
    {
        var status = (rawStatus ?? string.Empty).Trim();
        return status.StartsWith("FAILURE/MOVE", StringComparison.OrdinalIgnoreCase) ||
            status.StartsWith("FAILURE/POSTPROCESS", StringComparison.OrdinalIgnoreCase);
    }
}
