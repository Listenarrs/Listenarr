using Listenarr.Domain.Common;

namespace Listenarr.Application.Audiobooks.Files;

public partial class AudiobookFileService
{
    private Task<BasePathRegistrationOutcome> ApplyAuthoritativeBasePathAsync(
        Audiobook expectedAudiobook,
        string authoritativeBasePath,
        CancellationToken cancellationToken) =>
        filesystemMutationCoordinator.ExecuteExclusiveAsync(
            globalToken => audiobookOperationCoordinator.ExecuteExclusiveAsync(
                expectedAudiobook.Id,
                async token =>
                {
                    await moveQueueService.EnsureFilesystemMutationAllowedAsync(expectedAudiobook.Id, token);
                    var current = await audiobookRepository.GetByIdSnapshotAsync(
                        expectedAudiobook.Id,
                        token);
                    if (current == null)
                    {
                        return new BasePathRegistrationOutcome(false, null);
                    }

                    if (string.Equals(
                            current.BasePath,
                            authoritativeBasePath,
                            StringComparison.Ordinal))
                    {
                        return new BasePathRegistrationOutcome(true, null);
                    }

                    if (!await CanApplyRegistrationBasePathAsync(
                            current, expectedAudiobook.BasePath, authoritativeBasePath, token))
                    {
                        return new BasePathRegistrationOutcome(false, null);
                    }

                    var mutation = new AudiobookBasePathMutation(
                        expectedAudiobook.Id,
                        current.BasePath,
                        authoritativeBasePath);
                    var applied = await audiobookFileRepository.ApplyBasePathAsync(
                        mutation,
                        token);
                    return new BasePathRegistrationOutcome(
                        applied,
                        applied ? mutation : null);
                },
                globalToken),
            cancellationToken);

    private async Task<bool> CanApplyRegistrationBasePathAsync(
        Audiobook current, string? expectedBasePath, string requestedBasePath, CancellationToken token,
        bool allowScanRepair = false)
    {
        if (string.Equals(current.BasePath, requestedBasePath, StringComparison.Ordinal))
            return true;
        if (!string.Equals(current.BasePath, expectedBasePath, StringComparison.Ordinal))
            return false;
        if (string.IsNullOrWhiteSpace(current.BasePath))
        {
            if (current.Files is not { Count: > 0 } && string.IsNullOrWhiteSpace(current.FilePath))
                return true;
            if (!allowScanRepair
                || !FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    requestedBasePath, out var proposed, out _))
                return false;
            var configuredRoots = await GetRootFoldersForSemanticsAsync(token);
            var proposedResolution = await ResolveLibraryPathSemanticsAsync(proposed, configuredRoots, token);
            if (proposedResolution == null)
                return false;
            var semantics = proposedResolution.Semantics;
            bool Contained(string? path) =>
                !string.IsNullOrWhiteSpace(path)
                && FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    path, out var canonical, out _)
                && FileSystemPathIdentity.IsSameOrInside(canonical, proposed, semantics);
            if (current.Files is { Count: > 0 })
                return current.Files.All(file => Contained(
                    file.PathIdentityState == PathIdentityState.Valid && file.PathSyntax == semantics.Syntax
                        ? file.CanonicalPath : file.Path));
            return Contained(current.FilePath);
        }
        if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                current.BasePath, out var existing, out _)
            || !FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                requestedBasePath, out var requested, out _))
            return false;
        var roots = await GetRootFoldersForSemanticsAsync(token);
        var resolution = await ResolveLibraryPathSemanticsAsync(existing, roots, token);
        if (resolution == null)
            return false;
        return FileSystemPathIdentity.AreEquivalent(existing, requested, resolution.Semantics);
    }

}
