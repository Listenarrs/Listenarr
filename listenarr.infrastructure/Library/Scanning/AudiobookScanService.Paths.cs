using Listenarr.Domain.Common;

namespace Listenarr.Infrastructure.Library.Scanning;

internal sealed partial class AudiobookScanService
{
    private Dictionary<int, string> ResolveExistingPaths(
        Audiobook audiobook,
        IEnumerable<AudiobookFile> files,
        FileSystemPathSemantics semantics,
        ICollection<AudiobookScanDiagnostic> diagnostics)
    {
        var resolved = new Dictionary<int, string>();
        foreach (var file in files)
        {
            if (TryResolveStoredFilePath(
                audiobook,
                file,
                semantics,
                out var path,
                out var reason))
            {
                resolved[file.Id] = path;
                continue;
            }

            diagnostics.Add(new AudiobookScanDiagnostic(
                "StoredPathUnresolved",
                file.Path,
                reason ?? "The stored audiobook file path could not be resolved."));
        }

        return resolved;
    }

    private async Task<Dictionary<string, int>> BuildOwnershipMapAsync(
        FileSystemPathSemantics semantics,
        ICollection<AudiobookScanDiagnostic> diagnostics,
        CancellationToken cancellationToken)
    {
        var ownership = new Dictionary<string, int>(semantics.Comparer);
        var allFiles = await fileRepository.GetAllAsync(cancellationToken);
        foreach (var file in allFiles)
        {
            if (file.PathIdentityState != PathIdentityState.Valid
                || file.PathSyntax != semantics.Syntax
                || string.IsNullOrWhiteSpace(file.CanonicalPath))
            {
                continue;
            }

            string canonicalPath;
            try
            {
                canonicalPath = FileSystemPathIdentity.Canonicalize(
                    file.CanonicalPath,
                    semantics.Syntax);
            }
            catch (Exception exception) when (exception is
                ArgumentException or NotSupportedException or PathTooLongException)
            {
                diagnostics.Add(new AudiobookScanDiagnostic(
                    "OwnershipIdentityInvalid",
                    file.Path,
                    "The stored ownership identity is invalid for this filesystem."));
                continue;
            }

            if (ownership.TryGetValue(canonicalPath, out var existingOwner)
                && existingOwner != file.AudiobookId)
            {
                ownership[canonicalPath] = -1;
                diagnostics.Add(new AudiobookScanDiagnostic(
                    "OwnershipConflict",
                    canonicalPath,
                    $"The canonical path is claimed by audiobooks {existingOwner} and {file.AudiobookId}."));
                continue;
            }

            ownership[canonicalPath] = file.AudiobookId;
        }

        return ownership;
    }

    private string? PlanInitialBasePath(
        AudiobookScanCommand command,
        Audiobook audiobook,
        ScanDiscoveryResult discovery,
        int existingFileCount,
        IReadOnlyCollection<string> existingPaths,
        FileSystemPathSemantics semantics,
        ICollection<AudiobookScanDiagnostic> diagnostics)
    {
        if (!discovery.CanUpdateBasePath
            || discovery.AttributedFiles.Count == 0)
        {
            return audiobook.BasePath;
        }

        var planned = discovery.SelectedStableIdentifierBoundary
            ?? ScanPathPlanner.CalculateBasePath(
                discovery.AttributedFiles,
                semantics,
                discovery.CommonProvenBookBoundary(semantics),
                command.ScanRoot);
        if (string.IsNullOrWhiteSpace(planned))
        {
            return audiobook.BasePath;
        }

        if (IsFilesystemRoot(planned, semantics))
        {
            diagnostics.Add(new AudiobookScanDiagnostic(
                "BasePathRootRejected",
                planned,
                "A filesystem root cannot become an audiobook BasePath."));
            return audiobook.BasePath;
        }

        if (FileSystemPathIdentity.AreEquivalent(
                planned,
                command.ScanIdentity.BoundaryPath,
                semantics)
            && discovery.AttributedFiles.Any(path =>
                !FileSystemPathIdentity.AreEquivalent(
                    Path.GetDirectoryName(path) ?? path,
                    planned,
                    semantics)))
        {
            diagnostics.Add(new AudiobookScanDiagnostic(
                "ConfiguredRootBasePathRejected",
                planned,
                "The configured library root is broader than the attributed audiobook files."));
            return audiobook.BasePath;
        }

        // Discovery is evidence of file ownership, not a placement instruction.
        // A nonempty legacy placement is repaired explicitly, never by narrowing
        // to the deepest directory found during an ordinary scan.
        if (!string.IsNullOrWhiteSpace(audiobook.BasePath))
        {
            if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    audiobook.BasePath, out var canonicalBasePath, out _))
                diagnostics.Add(new AudiobookScanDiagnostic(
                    "LegacyPlacementRepairRequired", audiobook.BasePath,
                    "The stored audiobook directory is invalid or ambiguous and requires explicit repair."));
            else if (!FileSystemPathIdentity.AreEquivalent(canonicalBasePath, planned, semantics))
                diagnostics.Add(new AudiobookScanDiagnostic(
                    "ExistingBasePathPreserved", audiobook.BasePath,
                    "A scan cannot replace an established audiobook directory."));
            return audiobook.BasePath;
        }
        if (command.MoveOwned || !command.IsAuthoritativeScope)
            return audiobook.BasePath;

        // A missing placement is not permission to discard unresolved or
        // conflicting tracked-file evidence. An authoritative scan may
        // establish a directory only when it contains every existing reference.
        if (existingPaths.Count != existingFileCount
            || existingPaths.Any(path => !FileSystemPathIdentity.IsSameOrInside(path, planned, semantics))
            || (existingFileCount == 0 && !string.IsNullOrWhiteSpace(audiobook.FilePath)
                && (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                        audiobook.FilePath, out var legacyPath, out _)
                    || !FileSystemPathIdentity.IsSameOrInside(legacyPath, planned, semantics))))
        {
            diagnostics.Add(new AudiobookScanDiagnostic(
                "LegacyPlacementRepairRequired", planned,
                "Existing file references do not support the proposed audiobook directory."));
            return audiobook.BasePath;
        }

        return planned;
    }

    private static bool TryResolveStoredFilePath(
        Audiobook audiobook,
        AudiobookFile file,
        FileSystemPathSemantics semantics,
        out string path,
        out string? reason)
    {
        path = string.Empty;
        reason = null;
        try
        {
            if (file.PathIdentityState == PathIdentityState.Valid
                && file.PathSyntax == semantics.Syntax
                && !string.IsNullOrWhiteSpace(file.CanonicalPath))
            {
                path = FileSystemPathIdentity.Canonicalize(
                    file.CanonicalPath,
                    semantics.Syntax);
                return true;
            }

            if (string.IsNullOrWhiteSpace(file.Path))
            {
                reason = "The stored file path is empty.";
                return false;
            }

            if (FileSystemPathIdentity.TryDetectAbsoluteSyntax(
                    file.Path,
                    semantics.Syntax,
                    out _))
            {
                path = FileSystemPathIdentity.Canonicalize(
                    file.Path,
                    semantics.Syntax);
                return true;
            }

            if (FileSystemPathIdentity.TryDetectAbsoluteSyntax(file.Path, out _))
            {
                reason = "The stored file path uses an unexpected filesystem syntax.";
                return false;
            }

            if (string.IsNullOrWhiteSpace(audiobook.BasePath)
                || !FileSystemPathIdentity.TryResolveRelativePathWithinBase(
                    audiobook.BasePath,
                    file.Path,
                    semantics,
                    out path))
            {
                reason = "The relative stored file path cannot be resolved inside BasePath.";
                return false;
            }

            return true;
        }
        catch (Exception exception) when (exception is
            ArgumentException or NotSupportedException or PathTooLongException
            or System.Security.SecurityException)
        {
            reason = "The stored audiobook file path is invalid for this filesystem.";
            return false;
        }
    }

    private static bool IsFilesystemRoot(
        string path,
        FileSystemPathSemantics semantics)
    {
        var root = Path.GetPathRoot(path);
        return !string.IsNullOrWhiteSpace(root)
            && FileSystemPathIdentity.AreEquivalent(path, root, semantics);
    }
}
