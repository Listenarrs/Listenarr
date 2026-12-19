/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
namespace Listenarr.Application.Audiobooks.Jobs
{
    // Why an unmatched scan failed, in words the page can show: never the exception's own text,
    // which may name private paths
    public static class UnmatchedScanFailureReason
    {
        public const string FolderInaccessible = "folder-inaccessible";
        public const string FolderChanged = "folder-changed";
        public const string FolderUnavailable = "folder-unavailable";
        public const string ScanFailed = "scan-failed";
        // Sent by the page, never found by the server: its start was not answered after every try
        public const string StartUnanswered = "start-unanswered";

        // The reasons a page may report with a fail
        public static bool IsReportedByPage(string? reason) => reason == StartUnanswered;
    }

    public sealed class UnmatchedScanFailureException : InvalidOperationException
    {
        public UnmatchedScanFailureException(string reason, string message, Exception? innerException = null)
            : base(message, innerException)
        {
            Reason = reason;
        }

        public string Reason { get; }
    }

    public static class UnmatchedScanFailure
    {
        public static string ReasonOf(Exception failure) => failure switch
        {
            UnmatchedScanFailureException known => known.Reason,
            UnauthorizedAccessException or DirectoryNotFoundException =>
                UnmatchedScanFailureReason.FolderInaccessible,
            IOException => UnmatchedScanFailureReason.FolderUnavailable,
            _ => UnmatchedScanFailureReason.ScanFailed,
        };
    }
}
