using Listenarr.Domain.Common;

namespace Listenarr.Infrastructure.Persistence;

public sealed partial class FileRenameRecoveryReconciler
{
    private static bool IsTransientRecoveryFilesystemException(Exception exception)
    {
        if (exception is IOException or UnauthorizedAccessException)
        {
            return true;
        }
        if (exception is System.ComponentModel.Win32Exception native)
        {
            return native.NativeErrorCode is 5 or 13 or 16 or 30 or 32 or 33;
        }

        return exception is InvalidOperationException { InnerException: not null }
            && IsTransientRecoveryFilesystemException(exception.InnerException);
    }

    private static Task<GenerationMatchOutcome> ProbeTargetContentAsync(
        FileMutationJournal journal,
        CancellationToken cancellationToken) =>
        ProbePathContentAsync(
            journal.DestinationPath,
            journal.SourceLength,
            journal.SourceSha256,
            cancellationToken);

    private static Task<GenerationMatchOutcome> ProbeSourceContentAsync(
        FileMutationJournal journal,
        CancellationToken cancellationToken) =>
        ProbePathContentAsync(
            journal.SourcePath,
            journal.SourceLength,
            journal.SourceSha256,
            cancellationToken);

    private static async Task<GenerationMatchOutcome> ProbePathContentAsync(
        string path,
        long expectedLength,
        string? expectedSha256,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(expectedSha256))
        {
            return GenerationMatchOutcome.Mismatch;
        }

        try
        {
            var fullPath = Path.GetFullPath(path);
            var parentPath = Path.GetDirectoryName(fullPath);
            var fileName = Path.GetFileName(fullPath);
            if (string.IsNullOrWhiteSpace(parentPath)
                || string.IsNullOrWhiteSpace(fileName))
            {
                return GenerationMatchOutcome.Mismatch;
            }

            using var parent = PinnedDirectoryCreation.OpenPinnedHierarchyNoFollow(
                parentPath,
                createMissing: false);
            var openOutcome = parent.TryOpenExistingFileWithOutcome(
                fileName,
                requireDeleteAccess: false,
                out var openedFile);
            using var file = openedFile;
            if (openOutcome == PinnedFileOpenOutcome.NotFound)
            {
                return GenerationMatchOutcome.Missing;
            }
            if (openOutcome == PinnedFileOpenOutcome.Unavailable)
            {
                return GenerationMatchOutcome.Unavailable;
            }
            if (file == null || !file.IsRegularFile())
            {
                return GenerationMatchOutcome.Mismatch;
            }

            var fileVisibility = file.ProbeVisiblePathMatch();
            var parentVisibility = parent.ProbeVisiblePathMatch();
            if (fileVisibility == RegistrationPublicationMatchOutcome.Unavailable
                || parentVisibility == RegistrationPublicationMatchOutcome.Unavailable)
            {
                return GenerationMatchOutcome.Unavailable;
            }
            if (fileVisibility != RegistrationPublicationMatchOutcome.Match
                || parentVisibility != RegistrationPublicationMatchOutcome.Match)
            {
                return GenerationMatchOutcome.Mismatch;
            }

            return await file.MatchesAsync(
                    expectedLength,
                    expectedSha256,
                    cancellationToken)
                ? GenerationMatchOutcome.Match
                : GenerationMatchOutcome.Mismatch;
        }
        catch (Exception exception) when (
            FileSystemSafety.IsProvenMissingPathException(exception))
        {
            return GenerationMatchOutcome.Missing;
        }
        catch (Exception exception) when (IsTransientRecoveryFilesystemException(exception))
        {
            return GenerationMatchOutcome.Unavailable;
        }
        catch (Exception exception) when (exception is
            ArgumentException or InvalidOperationException
                or NotSupportedException or PathTooLongException
                or System.Security.SecurityException)
        {
            return GenerationMatchOutcome.Mismatch;
        }
    }

    private async Task<bool?> OwnerMetadataPointsToPathAsync(
        Audiobook audiobook,
        AudiobookFile? audiobookFile,
        string expectedPath,
        CancellationToken cancellationToken)
    {
        if (audiobookFile != null)
        {
            if (string.IsNullOrWhiteSpace(audiobookFile.Path))
            {
                return false;
            }

            var identity = await identityResolver.ResolveAsync(
                audiobook,
                audiobookFile.Path,
                cancellationToken);
            if (identity.State == PathIdentityState.Unavailable)
            {
                return null;
            }
            return identity.State == PathIdentityState.Valid
                && FileSystemPathIdentity.AreEquivalent(
                    identity.CanonicalPath,
                    expectedPath,
                    new FileSystemPathSemantics(
                        identity.Syntax,
                        identity.CaseSensitivity));
        }

        if (string.IsNullOrWhiteSpace(audiobook.FilePath))
        {
            return false;
        }
        var resolution = await semanticsResolver.ResolveAsync(
            expectedPath,
            FileSystemCaseSensitivityMode.Auto,
            cancellationToken);
        if (resolution.State == PathIdentityState.Unavailable)
        {
            return null;
        }
        if (resolution.State != PathIdentityState.Valid)
        {
            return false;
        }

        var storedSource = ResolveAbsoluteStoredPath(
            audiobook.FilePath,
            audiobook.BasePath);
        return FileSystemPathIdentity.AreEquivalent(
            storedSource,
            expectedPath,
            resolution.Semantics);
    }

    private async Task<PathNormalizationOutcome> NormalizeAudiobookPathsAsync(
        Audiobook audiobook,
        CancellationToken cancellationToken)
    {
        var oldBasePath = audiobook.BasePath;
        var resolvedFiles = new List<(
            AudiobookFile File,
            string Path,
            AudiobookFilePathIdentity Identity)>();
        foreach (var file in audiobook.Files ?? [])
        {
            if (string.IsNullOrWhiteSpace(file.Path))
            {
                continue;
            }

            var absolutePath = ResolveAbsoluteStoredPath(file.Path, oldBasePath);
            var identity = await identityResolver.ResolveAsync(
                audiobook,
                absolutePath,
                cancellationToken);
            if (identity.State == PathIdentityState.Unavailable)
            {
                return PathNormalizationOutcome.Unavailable;
            }
            if (identity.State != PathIdentityState.Valid)
            {
                return PathNormalizationOutcome.Conflict;
            }
            resolvedFiles.Add((file, absolutePath, identity));
        }

        foreach (var resolved in resolvedFiles)
        {
            resolved.File.ApplyPathIdentity(resolved.Path, resolved.Identity);
        }

        if (resolvedFiles.Count == 0)
        {
            if (!string.IsNullOrWhiteSpace(audiobook.FilePath))
            {
                var absoluteLegacyPath = ResolveAbsoluteStoredPath(
                    audiobook.FilePath,
                    oldBasePath);
                var identity = await identityResolver.ResolveAsync(
                    audiobook, absoluteLegacyPath, cancellationToken);
                if (identity.State == PathIdentityState.Unavailable)
                    return PathNormalizationOutcome.Unavailable;
                if (identity.State != PathIdentityState.Valid)
                    return PathNormalizationOutcome.Conflict;
                audiobook.FilePath = absoluteLegacyPath;
                var legacySemantics = new FileSystemPathSemantics(identity.Syntax, identity.CaseSensitivity);
                if (!ContainsAllRecoveredPaths(oldBasePath, [absoluteLegacyPath], legacySemantics))
                    audiobook.BasePath = Path.GetDirectoryName(absoluteLegacyPath);
            }
            return PathNormalizationOutcome.Success;
        }

        var firstIdentity = resolvedFiles[0].Identity;
        var semantics = new FileSystemPathSemantics(
            firstIdentity.Syntax,
            firstIdentity.CaseSensitivity);
        if (resolvedFiles.Any(item =>
                item.Identity.Syntax != semantics.Syntax
                || item.Identity.CaseSensitivity != semantics.CaseSensitivity))
        {
            return PathNormalizationOutcome.Conflict;
        }

        var directories = resolvedFiles
            .Select(item => Path.GetDirectoryName(item.Path))
            .Where(path => !string.IsNullOrWhiteSpace(path))
            .Cast<string>()
            .ToArray();
        var commonBasePath = FileUtils.GetCommonPathForDirectories(directories, semantics);
        if (string.IsNullOrWhiteSpace(commonBasePath))
        {
            return PathNormalizationOutcome.Conflict;
        }
        // Recovery of file metadata must not discard a committed logical book
        // directory just because every recovered file lives in a subfolder.
        if (!ContainsAllRecoveredPaths(oldBasePath, resolvedFiles.Select(item => item.Path), semantics))
            audiobook.BasePath = commonBasePath;
        var primary = resolvedFiles
            .OrderBy(item => item.Path, semantics.Comparer)
            .First();
        audiobook.FilePath = primary.Path;
        if (primary.File.Size > 0)
        {
            audiobook.FileSize = primary.File.Size;
        }

        return PathNormalizationOutcome.Success;
    }

    private static bool ContainsAllRecoveredPaths(
        string? basePath, IEnumerable<string> paths, FileSystemPathSemantics semantics) =>
        !string.IsNullOrWhiteSpace(basePath)
        && FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
            basePath, out var canonicalBase, out _)
        && paths.All(path => FileSystemPathIdentity.TryGetRelativePathWithinBase(
            canonicalBase, path, semantics, out var relative) && relative.Length > 0);

    private static string ResolveAbsoluteStoredPath(string path, string? basePath)
    {
        if (FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                path,
                out var absolutePath,
                out _))
        {
            return absolutePath;
        }
        if (string.IsNullOrWhiteSpace(basePath)
            || !FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                basePath,
                out var canonicalBase,
                out _)
            || Path.IsPathRooted(path))
        {
            throw new InvalidOperationException(
                "A recovered audiobook file path cannot be resolved against its stored base path.");
        }

        return Path.GetFullPath(Path.Combine(canonicalBase, path));
    }

    private enum GenerationMatchOutcome
    {
        Match,
        Missing,
        Mismatch,
        Unavailable
    }

    private enum PathNormalizationOutcome
    {
        Success,
        Conflict,
        Unavailable
    }
}
