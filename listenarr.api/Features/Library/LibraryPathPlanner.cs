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

using System.Text.RegularExpressions;
using Listenarr.Application.Common;
using Listenarr.Domain.Common;

namespace Listenarr.Api.Features.Library
{
    internal static class LibraryPathPlanner
    {
        public static string ComputeAudiobookBaseDirectoryFromPattern(
            Audiobook audiobook,
            string rootPath,
            string fileNamingPattern,
            IFileNamingService fileNamingService)
        {
            var relative = ComputeAudiobookRelativeDirectoryFromPattern(
                audiobook,
                fileNamingPattern,
                fileNamingService);
            return ResolvePathWithOptionalBase(rootPath, relative);
        }

        internal static string ComputeAudiobookRelativeDirectoryFromPattern(
            Audiobook audiobook,
            string fileNamingPattern,
            IFileNamingService fileNamingService)
        {
            string directoryPattern;
            if (!string.IsNullOrWhiteSpace(fileNamingPattern))
            {
                directoryPattern = fileNamingPattern;
                directoryPattern = Regex.Replace(directoryPattern, @"\{DiskNumber[^}]*\}", "", RegexOptions.IgnoreCase);
                directoryPattern = Regex.Replace(directoryPattern, @"\{ChapterNumber[^}]*\}", "", RegexOptions.IgnoreCase);
                directoryPattern = CleanDirectoryPattern(directoryPattern);

                if (string.IsNullOrWhiteSpace(directoryPattern) || !directoryPattern.Contains("/"))
                {
                    directoryPattern = "{Author}/{Title}";
                }
            }
            else
            {
                directoryPattern = "{Author}/{Title}";
            }

            if (!string.IsNullOrWhiteSpace(audiobook.Series) && !directoryPattern.Contains("{Series}"))
            {
                if (directoryPattern.Contains("{Author}/{Title}"))
                {
                    directoryPattern = directoryPattern.Replace("{Author}/{Title}", "{Author}/{Series}/{Title}");
                }
                else if (directoryPattern.Contains("{Author}/"))
                {
                    directoryPattern = directoryPattern.Replace("{Author}/", "{Author}/{Series}/");
                }
            }

            if (string.IsNullOrWhiteSpace(audiobook.Series))
            {
                directoryPattern = Regex.Replace(directoryPattern, @"\{Series[^}]*\}", string.Empty, RegexOptions.IgnoreCase);
                directoryPattern = CleanDirectoryPattern(directoryPattern);
            }

            var variables = AudiobookNamingTokens.ForBook(audiobook);

            return fileNamingService.ApplyNamingPattern(directoryPattern, variables, false);
        }

        private static string CleanDirectoryPattern(string pattern)
        {
            pattern = Regex.Replace(pattern, @"[\\/]\s*[\\/]", "/");
            pattern = Regex.Replace(pattern, @"^\s*[\\/]", "");
            return Regex.Replace(pattern, @"[\\/]\s*$", "");
        }

        private static string ResolvePathWithOptionalBase(string? basePath, string candidatePath)
        {
            return FileUtils.CombineWithOptionalBase(basePath, candidatePath);
        }
    }
}
