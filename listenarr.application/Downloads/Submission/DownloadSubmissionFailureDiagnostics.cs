/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
using System.Globalization;
using Listenarr.Application.Common;

namespace Listenarr.Application.Downloads.Submission;

/// <summary>
/// Durable history must not contain arbitrary exception messages, even when an
/// adapter wraps a remote failure in DownloadClientSubmissionException.
/// </summary>
internal static class DownloadSubmissionFailureDiagnostics
{
    private static readonly HashSet<string> KnownReasons = new(StringComparer.Ordinal)
    {
        "The download client did not return a verified download identifier.",
        "Failed to send the torrent to the download client.",
        "Unable to obtain a verified hash from the torrent metadata.",
        "Deluge requires a prepared torrent submission.",
        "Deluge requires prepared torrent bytes or a magnet link.",
        "Deluge did not return a verified torrent identifier.",
        "Deluge labels must contain only lowercase letters, numbers, '.', '_' or '-'.",
        "Enable the Label plugin in Deluge before using a category, or clear the category in Listenarr.",
        "Deluge added the torrent but could not label or remove it. Check the torrent in Deluge before retrying.",
        "Unable to apply the Deluge category. The added torrent was removed without deleting its data; check the Label plugin before retrying.",
        "NZBGet requires a prepared Usenet submission.",
        "NZBGet rejected the prepared NZB.",
        "qBittorrent requires a prepared torrent submission.",
        "qBittorrent authentication failed.",
        "SABnzbd requires a prepared Usenet submission.",
        "SABnzbd returned an empty submission response.",
        "SABnzbd did not return a verified queue identifier.",
        "SABnzbd returned invalid submission JSON.",
        "Transmission requires a prepared torrent submission.",
        "Transmission requires prepared torrent bytes or a verified magnet link.",
        "Transmission did not return a verified torrent identifier.",
        "Transmission did not return a verified duplicate torrent identifier."
    };

    internal static string Describe(Exception failure)
    {
        if (failure is DownloadClientSubmissionException)
        {
            var message = failure.Message;
            if (KnownReasons.Contains(message)) return message;

            // Reconstruct only the exact code-owned template and a valid HTTP status.
            const string prefix = "qBittorrent rejected the torrent with HTTP ";
            if (message.Length == prefix.Length + 4 &&
                message.StartsWith(prefix, StringComparison.Ordinal) && message.EndsWith('.') &&
                int.TryParse(message.AsSpan(prefix.Length, 3), NumberStyles.None, CultureInfo.InvariantCulture, out var status) &&
                status is >= 100 and <= 599)
            {
                return prefix + status.ToString(CultureInfo.InvariantCulture) + ".";
            }
        }

        var details = ExceptionLogDiagnostics.Describe(failure);
        return details.HttpStatus is >= 100 and <= 599
            ? $"Download client submission failed ({details.Type}, HTTP {details.HttpStatus})."
            : $"Download client submission failed ({details.Type}).";
    }
}
