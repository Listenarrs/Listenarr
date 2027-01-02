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

namespace Listenarr.Application.Mapping
{
    /// <summary>
    /// The download metadata that may leave the server. The server keeps the client-local content
    /// path and the file fingerprints for mapping, monitoring and recovery, but must not transmit
    /// them to user browsers.
    /// </summary>
    public static class BrowserDownloadMetadata
    {
        private static readonly HashSet<string> ServerOnlyKeys = new(StringComparer.OrdinalIgnoreCase)
        {
            "ClientContentPath",
            Download.ClientContentFingerprintsMetadataKey
        };

        public static Dictionary<string, object> From(Download download) =>
            (download.Metadata ?? [])
                .Where(entry => !ServerOnlyKeys.Contains(entry.Key))
                .ToDictionary(entry => entry.Key, entry => entry.Value);
    }
}
