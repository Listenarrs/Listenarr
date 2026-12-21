/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 */
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

namespace Listenarr.Domain.Common
{
    public static partial class FileUtils
    {
        private static string ExpandKnownWindowsPathSegments(string path, Func<string, string?> longPathResolver)
        {
            var pathRoot = Path.GetPathRoot(path);
            if (string.IsNullOrWhiteSpace(pathRoot))
            {
                return path;
            }

            var remainingPath = path[pathRoot.Length..];
            if (string.IsNullOrEmpty(remainingPath))
            {
                return path;
            }

            var hasTrailingSeparator = path.EndsWith(Path.DirectorySeparatorChar)
                || path.EndsWith(Path.AltDirectorySeparatorChar);

            var segments = remainingPath
                .Split(new[] { Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar }, StringSplitOptions.RemoveEmptyEntries);

            var currentPath = pathRoot;
            foreach (var normalizedSegment in segments.Select(NormalizeRelativePathSegment))
            {
                var candidatePath = Path.Join(currentPath, normalizedSegment);
                var resolvedPath = longPathResolver(candidatePath);
                currentPath = string.IsNullOrWhiteSpace(resolvedPath) ? candidatePath : resolvedPath!;
            }

            if (hasTrailingSeparator && !currentPath.EndsWith(Path.DirectorySeparatorChar) && !currentPath.EndsWith(Path.AltDirectorySeparatorChar))
            {
                currentPath += Path.DirectorySeparatorChar;
            }

            return currentPath;
        }

        private static string NormalizeRelativePathSegment(string segment)
        {
            if (string.IsNullOrEmpty(segment))
            {
                return string.Empty;
            }

            var normalizedSegment = segment.TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (!Path.IsPathRooted(normalizedSegment))
            {
                return normalizedSegment;
            }

            var root = Path.GetPathRoot(normalizedSegment);
            if (!string.IsNullOrEmpty(root) && normalizedSegment.Length >= root.Length)
            {
                normalizedSegment = normalizedSegment[root.Length..];
            }

            return normalizedSegment.TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }

        private static string? TryResolveLongWindowsPath(string path)
        {
            if (string.IsNullOrWhiteSpace(path))
            {
                return null;
            }

            if (!OperatingSystem.IsWindows())
            {
                return path;
            }

            var buffer = new StringBuilder(Math.Max(260, path.Length + 16));
            var result = GetLongPathName(path, buffer, buffer.Capacity);
            if (result == 0)
            {
                return null;
            }

            if (result > buffer.Capacity)
            {
                buffer = new StringBuilder((int)result);
                result = GetLongPathName(path, buffer, buffer.Capacity);
                if (result == 0)
                {
                    return null;
                }
            }

            return buffer.ToString();
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetLongPathName(string shortPath, StringBuilder longPathBuffer, int bufferLength);

        /// <summary>
        /// Returns a path composed of all the given segments. The returned path is OS agnostic (C:\ or /)
        /// </summary>
        public static string GetAbsolutePath(params string[] segments)
        {
            string root = Path.GetPathRoot(Environment.CurrentDirectory) ?? "/";
            return Path.Combine(root, Path.Combine(segments));
        }

        /// <summary>
        /// Joins relative path segments onto a base path without allowing rooted child segments.
        /// Leading separators on child segments are treated as relative separators.
        /// </summary>
        public static string CombineRelativePath(string basePath, params string[] segments)
        {
            if (string.IsNullOrWhiteSpace(basePath))
            {
                throw new ArgumentException("Base path is required.", nameof(basePath));
            }

            var combined = TrimTrailingPathSeparators(basePath);
            foreach (var segment in segments)
            {
                if (string.IsNullOrWhiteSpace(segment))
                {
                    continue;
                }

                var relativeSegment = NormalizePathSegmentForCombine(segment);
                if (Path.IsPathRooted(relativeSegment))
                {
                    throw new ArgumentException("Path segments must be relative.", nameof(segments));
                }

                combined = string.IsNullOrEmpty(combined)
                    ? relativeSegment
                    : combined + Path.DirectorySeparatorChar + relativeSegment;
            }

            return combined;
        }

        private static string NormalizePathSegmentForCombine(string segment)
        {
            var normalized = TrimLeadingPathSeparators(segment);
            return normalized
                .Replace('/', Path.DirectorySeparatorChar)
                .Replace('\\', Path.DirectorySeparatorChar);
        }

        private static bool ContainsRootedPathSegment(string path)
        {
            if (Path.IsPathRooted(path) || path.StartsWith(@"\\", StringComparison.Ordinal))
            {
                return true;
            }

            var segments = path.Split(new[] { '/', '\\' }, StringSplitOptions.RemoveEmptyEntries);
            return segments.Any(segment => Regex.IsMatch(segment, @"^[A-Za-z]:$"));
        }

        private static string TrimLeadingPathSeparators(string path)
            => path.TrimStart('/', '\\');

        private static string TrimTrailingPathSeparators(string path)
            => path.TrimEnd('/', '\\');

        // Use only for filesystem path identity. Windows paths are case-insensitive;
        // Linux/Docker paths are case-sensitive. Keep metadata keys, URLs, statuses,
        // extensions, and provider/source names on their own explicit comparers.
        public static StringComparer FilesystemPathComparerForCurrentOs => GetPathStringComparer();

        public static bool AreFilesystemPathsEquivalentForCurrentOs(string left, string right)
            => AreFilesystemPathsEquivalentForOs(left, right, OperatingSystem.IsWindows());

        public static bool AreFilesystemPathsEquivalentForOs(string left, string right, bool isWindows)
        {
            if (string.IsNullOrWhiteSpace(left) || string.IsNullOrWhiteSpace(right))
            {
                return false;
            }

            return string.Equals(
                NormalizeFullPathForBoundary(left, isWindows),
                NormalizeFullPathForBoundary(right, isWindows),
                GetPathComparison(isWindows));
        }

        public static bool IsPathSameOrInsideForOs(string candidatePath, string basePath, bool isWindows)
            => IsPathSameOrInside(candidatePath, basePath, isWindows);

        private static StringComparison GetPathComparison()
            => GetPathComparison(OperatingSystem.IsWindows());

        private static StringComparison GetPathComparison(bool isWindows)
            => isWindows
                ? StringComparison.OrdinalIgnoreCase
                : StringComparison.Ordinal;

        private static StringComparer GetPathStringComparer()
            => OperatingSystem.IsWindows()
                ? StringComparer.OrdinalIgnoreCase
                : StringComparer.Ordinal;

        private static string NormalizeFullPathForBoundary(string path)
            => NormalizeFullPathForBoundary(path, OperatingSystem.IsWindows());

        private static string NormalizeFullPathForBoundary(string path, bool isWindows)
        {
            return isWindows
                ? NormalizeWindowsPathForBoundary(path)
                : NormalizeUnixPathForBoundary(path);
        }

        private static string NormalizeUnixPathForBoundary(string path)
        {
            var fullPath = OperatingSystem.IsWindows()
                ? NormalizeUnixDirectoryPathSyntax(path)
                : Path.GetFullPath(path);

            return IsUnixRootOnly(fullPath)
                ? "/"
                : fullPath.TrimEnd('/');
        }

        private static string NormalizeWindowsPathForBoundary(string path)
        {
            var normalizedPath = NormalizeWindowsDirectoryPathSyntax(path);
            var rootLength = GetWindowsRootLength(normalizedPath);
            if (rootLength <= 0)
            {
                if (IsWindowsCurrentDriveRoot(normalizedPath))
                {
                    return normalizedPath.Replace('/', '\\');
                }

                return OperatingSystem.IsWindows()
                    ? Path.GetFullPath(normalizedPath).TrimEnd('\\', '/')
                    : normalizedPath.Replace('/', '\\').TrimEnd('\\');
            }

            var root = NormalizeWindowsRootForStorage(normalizedPath[..rootLength]);
            var remainingPath = normalizedPath[rootLength..].Trim('\\', '/');
            if (string.IsNullOrEmpty(remainingPath))
            {
                return root;
            }

            return root.TrimEnd('\\') + "\\" + remainingPath;
        }

        private static bool EndsWithDirectorySeparatorForOs(string path, bool isWindows)
            => isWindows
                ? path.EndsWith('\\') || path.EndsWith('/')
                : path.EndsWith('/');

        /// <summary>
        /// Create a filesystem-safe name from arbitrary text by removing invalid path characters
        /// and normalizing whitespace. Keeps it conservative to avoid unexpected folder creation.
        /// </summary>
        public static string SafeFileName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return "unknown";
            // Remove invalid path chars
            var invalid = Path.GetInvalidFileNameChars();
            var cleaned = new string(name.Where(c => !invalid.Contains(c)).ToArray());
            // Replace sequences of non-alphanumeric characters with single space
            var normalized = System.Text.RegularExpressions.Regex.Replace(cleaned, "[^A-Za-z0-9]+", " ");
            normalized = normalized.Trim();
            return normalized.Length == 0 ? "unknown" : normalized;
        }

        /// <summary>
        /// Combines a relative candidate path with an optional base path without trimming
        /// path-segment whitespace. The base path may be a filesystem root (/, C:\, or
        /// \\server\share), so do not trim separators from the base before joining.
        /// </summary>
        public static string CombineWithOptionalBase(string? basePath, string candidatePath)
        {
            if (string.IsNullOrEmpty(candidatePath))
            {
                return candidatePath;
            }

            if (Path.IsPathRooted(candidatePath) || string.IsNullOrEmpty(basePath))
            {
                return candidatePath;
            }

            var relativePath = candidatePath.TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (Path.IsPathRooted(relativePath))
            {
                return relativePath;
            }

            return Path.Join(basePath, relativePath);
        }

        /// <summary>
        /// Combines an external base path (e.g. save_path reported by a remote download client)
        /// with a relative child path (e.g. name or file path) without applying host OS path semantics.
        /// Preserves the path separator style (Unix '/' vs Windows '\') of the external filesystem identity.
        /// </summary>
        public static string CombineExternalPath(string? basePath, string? candidatePath)
        {
            var baseStr = basePath ?? string.Empty;
            var candidateStr = candidatePath ?? string.Empty;

            if (string.IsNullOrEmpty(baseStr))
            {
                return candidateStr;
            }

            if (string.IsNullOrEmpty(candidateStr))
            {
                return baseStr;
            }

            // The base owns the syntax. A backslash can be a literal Unix filename
            // character, and whitespace in either path is part of its identity.
            var isWindowsRemote = baseStr.StartsWith(@"\\", StringComparison.Ordinal)
                || Regex.IsMatch(baseStr, @"^[A-Za-z]:[\\/]");

            var remoteSep = isWindowsRemote ? '\\' : '/';
            var separators = isWindowsRemote ? new[] { '\\', '/' } : new[] { '/' };
            if (candidateStr.Split(separators).Any(segment => segment is "." or ".."))
            {
                return string.Empty;
            }

            if (candidateStr.StartsWith('/')
                || (isWindowsRemote && (candidateStr.StartsWith('\\')
                    || Regex.IsMatch(candidateStr, @"^[A-Za-z]:"))))
            {
                var syntax = isWindowsRemote ? FileSystemPathSyntax.Windows : FileSystemPathSyntax.Unix;
                var absoluteCandidate = isWindowsRemote ? candidateStr.Replace('/', '\\') : candidateStr;
                return FileSystemPathIdentity.IsSameOrInside(absoluteCandidate, baseStr,
                    new FileSystemPathSemantics(syntax, FileSystemCaseSensitivity.Sensitive))
                    ? absoluteCandidate : string.Empty;
            }

            var normalizedCandidate = isWindowsRemote
                ? candidateStr.Replace('/', '\\').TrimStart('\\')
                : candidateStr;

            var trimmedBase = isWindowsRemote ? baseStr.TrimEnd('/', '\\') : baseStr.TrimEnd('/');

            return trimmedBase + remoteSep + normalizedCandidate;
        }
    }
}
