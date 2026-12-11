using Listenarr.Application.Common;
using Listenarr.Application.Common.Exceptions;
using Listenarr.Domain.Common;

namespace Listenarr.Application.Audiobooks.Moving;

public sealed partial class AudiobookDestinationRewriteService
{
    public Task<AudiobookDestinationRewriteResult> PrepareImportDestinationAsync(
        int audiobookId, string destinationRoot, CancellationToken cancellationToken = default) =>
        _mutationCoordinator.ExecuteExclusiveAsync(
            token => _audiobookOperationCoordinator.ExecuteExclusiveAsync(
                audiobookId, inner => PrepareImportDestinationCoreAsync(audiobookId, destinationRoot, inner), token),
            cancellationToken);

    private async Task<AudiobookDestinationRewriteResult> PrepareImportDestinationCoreAsync(
        int audiobookId, string destinationRoot, CancellationToken ct)
    {
        await _moveQueueService.EnsureFilesystemMutationAllowedAsync(audiobookId, ct);
        var book = await _repo.GetByIdSnapshotAsync(audiobookId, ct)
            ?? throw new ApplicationNotFoundException("audiobook_not_found", "Audiobook not found");
        var root = await ResolveDestinationAsync(destinationRoot, ct);
        var semantics = root.TargetBoundary.Semantics;
        if (!FileSystemPathIdentity.AreEquivalent(root.Path, root.TargetBoundary.Path, semantics))
            throw new ApplicationValidationException("destination_path_invalid", "Select a configured library root.");

        // An existing custom or flat placement in the selected root stays authoritative.
        if (!string.IsNullOrWhiteSpace(book.BasePath)
            && FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(book.BasePath, out var current, out _)
            && FileSystemPathIdentity.IsSameOrInside(current, root.Path, semantics))
        {
            var existing = await ResolveDestinationAsync(current, ct);
            if (await _relocationService.IsBoundaryProtectedAsync(existing.Path, existing.TargetBoundary.Semantics, ct))
                throw new ApplicationConflictException("move_relocation_conflict", "The audiobook is inside an active root relocation.");
            return new AudiobookDestinationRewriteResult(audiobookId, current, book.BasePath);
        }

        // This operation is not a physical move. A local cover beneath the
        // current placement is also a file reference, even without audio.
        if (book.Files is { Count: > 0 } || !string.IsNullOrWhiteSpace(book.FilePath)
            || HasLocalCoverWithinPlacement(book))
            throw new ApplicationConflictException("import_destination_has_files", "Move the existing audiobook to the selected root before importing additional files.");

        var plan = await AudiobookDestinationPlanner.ResolveAsync(book, null, root.Path,
            _rootFolderService, _configService, _fileSystem, _fileNamingService, ct);
        if (plan.ErrorCode != null)
            throw new ApplicationValidationException(plan.ErrorCode, plan.ErrorMessage!);
        var target = await ResolveDestinationAsync(plan.BasePath!, ct);
        var others = await _repo.GetOtherPathReferenceSnapshotsAsync(audiobookId, ct);
        if (others.Any(other => !string.IsNullOrWhiteSpace(other.BasePath)
            && FileSystemPathIdentity.StoredPathMayIdentifySamePath(other.BasePath, target.Path, target.TargetBoundary.Semantics)))
            throw new ApplicationConflictException("destination_path_blocked", "Destination is already assigned to another audiobook in the library.");

        return await RewriteDestinationCoreAsync(audiobookId, target.Path, book.BasePath, ct);
    }

    private static bool HasLocalCoverWithinPlacement(Audiobook book) =>
        !string.IsNullOrWhiteSpace(book.BasePath)
        && !string.IsNullOrWhiteSpace(book.ImageUrl)
        && !(Uri.TryCreate(book.ImageUrl, UriKind.Absolute, out var uri) && !uri.IsFile)
        && FileSystemPathIdentity.TryDetectAbsoluteSyntax(book.BasePath, out var syntax)
        && FileSystemPathIdentity.TryDetectAbsoluteSyntax(book.ImageUrl, syntax, out var coverSyntax)
        && coverSyntax == syntax
        && FileSystemPathIdentity.StoredBoundaryMayContainPath(book.BasePath, book.ImageUrl,
            syntax, FileSystemCaseSensitivityMode.Auto);
}
