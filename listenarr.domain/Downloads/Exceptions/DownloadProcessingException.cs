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
namespace Listenarr.Domain.Downloads.Exceptions
{
    public class DownloadProcessingException : Exception
    {
        public string SafeDetail { get; }

        public DownloadProcessingException(string message, Exception? innerException = null)
            : base(message, innerException)
        {
            SafeDetail = "Download processing failed";
        }

        public DownloadProcessingException(DownloadProcessingFailure failure)
            : base(failure.ToString())
        {
            SafeDetail = failure switch
            {
                DownloadProcessingFailure.MissingDownload => "The download does not exist anymore",
                DownloadProcessingFailure.NotReady => "The download is not ready for importation",
                DownloadProcessingFailure.MissingPath => "The download has no path set",
                DownloadProcessingFailure.MissingAudiobook => "The download has no audiobook related to it",
                DownloadProcessingFailure.MissingClient => "The download has no download client",
                DownloadProcessingFailure.AudiobookUnavailable => "The download's audiobook cannot be retrieved",
                DownloadProcessingFailure.ClientUnavailable => "The download client cannot be retrieved",
                _ => "Download processing failed"
            };
        }
    }

    public enum DownloadProcessingFailure
    {
        MissingDownload,
        NotReady,
        MissingPath,
        MissingAudiobook,
        MissingClient,
        AudiobookUnavailable,
        ClientUnavailable
    }
}
