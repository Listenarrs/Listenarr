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
using System.Globalization;
using Listenarr.Domain.Common;
using Microsoft.Extensions.Logging;

namespace Listenarr.Application.Common
{
    public partial class FileNamingService : IFileNamingService
    {
        private const string EmptyNamingMarker = "\u0001";
        private const char EmptyNamingMarkerChar = '\u0001';
        private static readonly HashSet<char> PortableInvalidFileNameChars = BuildPortableInvalidFileNameChars();
        private static readonly HashSet<string> ReservedWindowsDeviceNames = new(StringComparer.OrdinalIgnoreCase)
        {
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "COM¹", "COM²", "COM³",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
            "LPT¹", "LPT²", "LPT³"
        };

        private readonly IConfigurationService _configService;
        private readonly ILogger<FileNamingService> _logger;
        private readonly IFileSystemSemanticsResolver? _semanticsResolver;

        public FileNamingService(
            IConfigurationService configService,
            ILogger<FileNamingService> logger,
            IFileSystemSemanticsResolver? semanticsResolver = null)
        {
            _configService = configService;
            _logger = logger;
            _semanticsResolver = semanticsResolver;
        }

        /// <summary>
        /// Apply the configured file naming pattern to generate the output path from settings
        /// </summary>
        public async Task<string> GenerateFilePathAsync(
            AudioMetadata metadata,
            string originalExtension = ".m4b")
        {
            var settings = await _configService.GetApplicationSettingsAsync() ?? new ApplicationSettings();
            return await GenerateFilePathAsync(metadata, settings.OutputPath, originalExtension);
        }

        public async Task<string> GenerateFilePathAsync(
            AudioMetadata metadata,
            string outputPath,
            string originalExtension = ".m4b")
        {
            var settings = await _configService.GetApplicationSettingsAsync() ?? new ApplicationSettings();
            var folderPattern = settings.FolderNamingPattern;

            // Determine if this is a multi-file import (has disk or chapter number)
            bool isMultiFile = metadata.DiscNumber.HasValue || metadata.TrackNumber.HasValue;
            var filePattern = isMultiFile
                ? settings.MultiFileNamingPattern
                : settings.FileNamingPattern;

            var effectiveFolderPattern = folderPattern;
            try
            {
                if (!string.IsNullOrWhiteSpace(outputPath) && !string.IsNullOrWhiteSpace(settings.OutputPath))
                {
                    var requestedIsHostPath = FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                        outputPath,
                        out var requestedRoot,
                        out _);
                    var configuredIsHostPath = FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                        settings.OutputPath,
                        out var configuredRoot,
                        out _);
                    if (requestedIsHostPath
                        && (!configuredIsHostPath
                            || !await AreEquivalentOutputRootsAsync(requestedRoot, configuredRoot)))
                    {
                        // Caller provided a custom base path (e.g., audiobook BasePath) -> skip folder pattern.
                        // A configured root from another host cannot authorize the current native path.
                        effectiveFolderPattern = string.Empty;
                    }
                }
            }
            catch (Exception caughtEx_2) when (caughtEx_2 is not OperationCanceledException && caughtEx_2 is not OutOfMemoryException && caughtEx_2 is not StackOverflowException)
            {
                // If paths are invalid, fall back to configured folder pattern
                System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
            }

            var variables = BuildVariables(metadata);

            // Diagnostic logging: record the variables used for pattern replacement
            try
            {
                var dbg = string.Join(", ", variables.Select(kv => $"{kv.Key}='{kv.Value}'"));
                _logger.LogInformation("FileNamingService variables: {Vars}", dbg);
            }
            catch (Exception caughtEx_3) when (caughtEx_3 is not OperationCanceledException && caughtEx_3 is not OutOfMemoryException && caughtEx_3 is not StackOverflowException)
            {
                // ignore logging errors
                System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
            }

            string relativePath;
            if (string.IsNullOrWhiteSpace(effectiveFolderPattern))
            {
                // Legacy behavior: use FileNamingPattern as the full relative path pattern
                var legacyPattern = string.IsNullOrWhiteSpace(filePattern)
                    ? "{Author}/{Series}/{Title}"
                    : filePattern;

                relativePath = ApplyNamingPattern(legacyPattern, variables);
            }
            else
            {
                // New behavior: separate folder and file patterns
                var effectiveFilePattern = string.IsNullOrWhiteSpace(filePattern) ? "{Title}" : filePattern;

                var folderRelative = ApplyNamingPattern(effectiveFolderPattern, variables, treatAsFilename: false);

                // Normalize path separators to platform-specific ones
                if (!string.IsNullOrWhiteSpace(folderRelative))
                {
                    folderRelative = folderRelative.Replace('/', Path.DirectorySeparatorChar)
                                                   .Replace('\\', Path.DirectorySeparatorChar);
                }

                var patternAllowsSubfolders = effectiveFilePattern.IndexOf("DiskNumber", StringComparison.OrdinalIgnoreCase) >= 0
                    || effectiveFilePattern.IndexOf("ChapterNumber", StringComparison.OrdinalIgnoreCase) >= 0
                    || effectiveFilePattern.IndexOf('/') >= 0
                    || effectiveFilePattern.IndexOf('\\') >= 0;

                var fileRelative = ApplyNamingPattern(effectiveFilePattern, variables, treatAsFilename: !patternAllowsSubfolders);

                relativePath = string.IsNullOrWhiteSpace(folderRelative)
                    ? fileRelative
                    : CombineWithOptionalBase(folderRelative, fileRelative);
            }

            // Ensure it has the correct extension
            if (!relativePath.EndsWith(originalExtension, StringComparison.OrdinalIgnoreCase))
            {
                relativePath += originalExtension;
            }

            // Combine with the provided output path
            var fullPath = string.IsNullOrWhiteSpace(outputPath)
                ? relativePath
                : CombineWithOptionalBase(outputPath, relativePath);

            fullPath = EnsurePathWithinLimits(fullPath);

            _logger.LogInformation("Generated file path: {FilePath}", fullPath);
            return fullPath;
        }

        private async Task<bool> AreEquivalentOutputRootsAsync(string requestedRoot, string configuredRoot)
        {
            if (_semanticsResolver != null)
            {
                var resolution = await _semanticsResolver.ResolveAsync(
                    configuredRoot,
                    FileSystemCaseSensitivityMode.Auto);
                if (resolution.State == PathIdentityState.Valid)
                {
                    return FileSystemPathIdentity.AreEquivalent(
                        requestedRoot,
                        configuredRoot,
                        resolution.Semantics);
                }
            }

            return string.Equals(
                FileSystemPathIdentity.Canonicalize(requestedRoot, GetNativePathSyntax()),
                FileSystemPathIdentity.Canonicalize(configuredRoot, GetNativePathSyntax()),
                StringComparison.Ordinal);
        }

        private static FileSystemPathSyntax GetNativePathSyntax() =>
            OperatingSystem.IsWindows() ? FileSystemPathSyntax.Windows : FileSystemPathSyntax.Unix;

        public string ApplyNamingPattern(string pattern, Dictionary<string, object> variables, bool treatAsFilename = false)
        {
            if (string.IsNullOrWhiteSpace(pattern))
            {
                return "";
            }

            // Metadata is sanitized before insertion, so this control character cannot
            // occur in a rendered value. Discard literal occurrences in the pattern too.
            var result = pattern.Replace(EmptyNamingMarker, string.Empty);

            // Regex to match variables: {VariableName} or {VariableName:Format}
            var variableRegex = new Regex(@"\{(\w+)(?::([^}]+))?\}", RegexOptions.IgnoreCase);

            // Mark missing values until cleanup can distinguish them from literal punctuation.
            result = variableRegex.Replace(result, match =>
            {
                var variableName = match.Groups[1].Value;
                var format = match.Groups[2].Success ? match.Groups[2].Value : null;

                if (variables.TryGetValue(variableName, out var value))
                {
                    // Handle empty values
                    if (value == null || string.IsNullOrWhiteSpace(value.ToString()))
                    {
                        return EmptyNamingMarker;
                    }

                    string renderedValue;

                    // Apply formatting if specified
                    if (!string.IsNullOrEmpty(format))
                    {
                        // For numeric values with format (e.g., {DiskNumber:00})
                        if (value is int intValue)
                        {
                            renderedValue = intValue.ToString(format, CultureInfo.InvariantCulture);
                        }
                        else if (int.TryParse(value.ToString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedInt))
                        {
                            renderedValue = parsedInt.ToString(format, CultureInfo.InvariantCulture);
                        }
                        else
                        {
                            renderedValue = value.ToString() ?? string.Empty;
                        }
                    }
                    else
                    {
                        renderedValue = value.ToString() ?? string.Empty;
                    }

                    return SanitizePathComponent(renderedValue);
                }

                // Variable not found, return marker so we can optionally remove surrounding chars
                _logger.LogWarning("Variable {VariableName} not found in naming pattern", variableName);
                return EmptyNamingMarker;
            });

            // Only explicit pattern separators can establish directory boundaries.
            // Clean each component independently; an absent token never creates a slash.
            var parts = result.Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries)
                .Select(CleanNamingComponent)
                .Where(part => part.Length > 0)
                .ToList();

            if (treatAsFilename)
            {
                return SanitizePathComponent(parts.Count > 0 ? parts[^1] : string.Empty);
            }

            // Preserve existing adjacent duplicate component handling.
            for (int i = parts.Count - 1; i > 0; i--)
            {
                if (string.Equals(parts[i], parts[i - 1], StringComparison.OrdinalIgnoreCase))
                    parts.RemoveAt(i);
            }

            return string.Join(Path.DirectorySeparatorChar.ToString(), parts.Select(SanitizePathComponent));
        }

        private static string CleanNamingComponent(string component)
        {
            if (component.Contains(EmptyNamingMarker, StringComparison.Ordinal))
            {
                component = CollapseEmptyNamingGroups(component);

                // Keep one configured delimiter between surviving values, but none
                // at a component or bracket boundary. Prefer punctuation over spaces.
                // Match maximal separator runs rather than retrying an unanchored
                // separator prefix at every position in a long literal run.
                component = Regex.Replace(component, @"[\s\-–—:_\x01]+", match =>
                {
                    var run = match.ValueSpan;
                    var first = run.IndexOf(EmptyNamingMarkerChar);
                    if (first < 0)
                        return match.Value;

                    var end = match.Index + match.Length;
                    if (match.Index == 0 || end == component.Length
                        || component[match.Index - 1] is '(' or '[' or '{'
                        || component[end] is ')' or ']' or '}')
                        return string.Empty;

                    var before = run[..first];
                    var after = run[(run.LastIndexOf(EmptyNamingMarkerChar) + 1)..];
                    return (!after.IsWhiteSpace() || before.IsWhiteSpace() && after.Length > 0
                        ? after : before).ToString();
                });
            }

            return Regex.Replace(component, @"\s{2,}", " ").Trim();
        }

        private static string CollapseEmptyNamingGroups(string component)
        {
            // Compact in place as matched closing brackets arrive. Nested empty
            // groups become a single marker without repeatedly rescanning the string.
            var buffer = component.ToCharArray();
            var length = 0;
            foreach (var character in component)
            {
                var opening = character switch { ')' => '(', ']' => '[', '}' => '{', _ => '\0' };
                if (opening != '\0')
                {
                    var index = length - 1;
                    var hasMarker = false;
                    while (index >= 0)
                    {
                        var value = buffer[index];
                        if (value == EmptyNamingMarkerChar)
                            hasMarker = true;
                        else if (!char.IsWhiteSpace(value) && value is not ('-' or '–' or '—' or ':' or '_'))
                            break;
                        index--;
                    }

                    if (hasMarker && index >= 0 && buffer[index] == opening)
                    {
                        length = index;
                        buffer[length++] = EmptyNamingMarkerChar;
                        continue;
                    }
                }
                buffer[length++] = character;
            }
            return new string(buffer, 0, length);
        }

        public string ApplyNamingPattern(string pattern, AudioMetadata metadata, bool treatAsFilename = false)
        {
            var variables = BuildVariables(metadata);
            return ApplyNamingPattern(pattern, variables, treatAsFilename);
        }

        public string ApplyNamingPattern(string pattern, AudibleBookMetadata metadata, bool treatAsFilename = false)
        {
            var variables = BuildVariables(metadata);
            return ApplyNamingPattern(pattern, variables, treatAsFilename);
        }
    }
}
