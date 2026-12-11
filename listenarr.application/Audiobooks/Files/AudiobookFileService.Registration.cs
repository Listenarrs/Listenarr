using Listenarr.Domain.Common;

namespace Listenarr.Application.Audiobooks.Files;

public partial class AudiobookFileService
{
    private sealed class AudiobookBasePathCommitContext
    {
        public string? ExpectedBasePath { get; init; }
        public bool AllowScanRepair { get; init; }
        public AudiobookBasePathMutation? Mutation { get; set; }
    }

    private sealed record BasePathRegistrationOutcome(
        bool Success,
        AudiobookBasePathMutation? Mutation);

    public Task<bool> RegisterPublishedGenerationAsync(
        Audiobook audiobook,
        AudiobookFileOwnershipCheckResult initialOwnership,
        IAudiobookFileRegistrationLease registrationLease,
        string? source = "scan",
        CancellationToken cancellationToken = default) =>
        RegisterPublishedGenerationCoreAsync(
            audiobook,
            initialOwnership,
            registrationLease,
            authoritativeBasePath: null,
            source,
            cancellationToken);

    public Task<bool> RegisterPublishedGenerationWithBasePathAsync(
        Audiobook audiobook,
        AudiobookFileOwnershipCheckResult initialOwnership,
        IAudiobookFileRegistrationLease registrationLease,
        string authoritativeBasePath,
        string? source = "scan",
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(authoritativeBasePath);
        return RegisterPublishedGenerationCoreAsync(
            audiobook,
            initialOwnership,
            registrationLease,
            FileUtils.NormalizeStoredPath(authoritativeBasePath),
            source,
            cancellationToken);
    }

    public Task<bool> RegisterCompatibilityPublicationAsync(
        Audiobook audiobook,
        AudiobookFileOwnershipCheckResult initialOwnership,
        IAudiobookFileRegistrationLease registrationLease,
        string? source = "scan",
        CancellationToken cancellationToken = default) =>
        RegisterCompatibilityPublicationCoreAsync(
            audiobook,
            initialOwnership,
            registrationLease,
            authoritativeBasePath: null,
            source,
            cancellationToken);

    public Task<bool> RegisterCompatibilityPublicationWithBasePathAsync(
        Audiobook audiobook,
        AudiobookFileOwnershipCheckResult initialOwnership,
        IAudiobookFileRegistrationLease registrationLease,
        string authoritativeBasePath,
        string? source = "scan",
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(authoritativeBasePath);
        return RegisterCompatibilityPublicationCoreAsync(
            audiobook,
            initialOwnership,
            registrationLease,
            FileUtils.NormalizeStoredPath(authoritativeBasePath),
            source,
            cancellationToken);
    }

    private async Task<bool> RegisterCompatibilityPublicationCoreAsync(
        Audiobook audiobook,
        AudiobookFileOwnershipCheckResult initialOwnership,
        IAudiobookFileRegistrationLease registrationLease,
        string? authoritativeBasePath,
        string? source,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(audiobook);
        ArgumentNullException.ThrowIfNull(registrationLease);
        // Compatibility registration is path/content based. A live lease may
        // expose a physical object identity, but it is deliberately ignored here
        // rather than persisted as scan or metadata authority.
        if (!registrationLease.MatchesCurrentPublication()
            || !registrationLease.PrepareCleanupRecovery(audiobook.Id))
        {
            return false;
        }

        BasePathRegistrationOutcome registration;
        switch (initialOwnership.Outcome)
        {
            case AudiobookFileOwnershipCheckOutcome.Available:
                registration = authoritativeBasePath == null
                    ? new BasePathRegistrationOutcome(
                        await EnsureAudiobookFileAsync(
                            audiobook,
                            registrationLease,
                            source,
                            cancellationToken),
                        null)
                    : await EnsureAudiobookFileWithBasePathAsync(
                        audiobook,
                        registrationLease,
                        authoritativeBasePath,
                        source,
                        cancellationToken);
                break;

            case AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook:
                // A pre-existing diagnostic physical identity does not veto a
                // live verified publication of the same tracked path.
                registration = authoritativeBasePath == null
                    ? new BasePathRegistrationOutcome(true, null)
                    : await ApplyAuthoritativeBasePathAsync(
                        audiobook,
                        authoritativeBasePath,
                        cancellationToken);
                break;

            default:
                return false;
        }

        if (!registration.Success)
        {
            return false;
        }

        ApplyCommittedBasePath(audiobook, registration.Mutation);
        var completion = registrationLease.CompletePublication();
        return completion is RegistrationPublicationCompletion.Completed
            or RegistrationPublicationCompletion.CommittedCleanupPending;
    }

    private async Task<bool> RegisterPublishedGenerationCoreAsync(
        Audiobook audiobook,
        AudiobookFileOwnershipCheckResult initialOwnership,
        IAudiobookFileRegistrationLease registrationLease,
        string? authoritativeBasePath,
        string? source,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(audiobook);
        ArgumentNullException.ThrowIfNull(registrationLease);
        if (IsScanOrMetadataSource(source)
            || !registrationLease.HasDurablePhysicalObjectIdentity)
        {
            return await RegisterCompatibilityPublicationCoreAsync(
                audiobook,
                initialOwnership,
                registrationLease,
                authoritativeBasePath,
                source,
                cancellationToken);
        }
        if (!registrationLease.MatchesCurrentPublication()
            || !registrationLease.PrepareCleanupRecovery(audiobook.Id))
        {
            return false;
        }

        var ownership = initialOwnership;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            switch (ownership.Outcome)
            {
                case AudiobookFileOwnershipCheckOutcome.Available:
                    {
                        var registration = authoritativeBasePath == null
                            ? new BasePathRegistrationOutcome(
                                await EnsureAudiobookFileAsync(
                                    audiobook,
                                    registrationLease,
                                    source,
                                    cancellationToken),
                                null)
                            : await EnsureAudiobookFileWithBasePathAsync(
                                audiobook,
                                registrationLease,
                                authoritativeBasePath,
                                source,
                                cancellationToken);
                        if (registration.Success)
                        {
                            ApplyCommittedBasePath(audiobook, registration.Mutation);
                            if (ProbeCurrentPublication(registrationLease)
                                != RegistrationPublicationMatchOutcome.Mismatch)
                            {
                                return await CompleteRegisteredPublicationAsync(
                                    audiobook,
                                    registrationLease,
                                    registration.Mutation);
                            }

                            await RollbackPublishedGenerationIfStaleAsync(
                                audiobook,
                                registrationLease,
                                registration.Mutation);
                            return false;
                        }

                        ownership = await CheckAudiobookFileOwnershipAsync(
                            audiobook,
                            registrationLease.PublicPath,
                            authoritativeBasePath
                                ?? Path.GetDirectoryName(registrationLease.PublicPath),
                            cancellationToken);
                        continue;
                    }

                case AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook:
                    {
                        var existingFile = ownership.ExistingFile;
                        if (existingFile == null)
                        {
                            return false;
                        }

                        if (!string.IsNullOrWhiteSpace(
                                existingFile.PhysicalObjectIdentity)
                            && registrationLease.MatchesPhysicalObjectIdentity(
                                existingFile.PhysicalObjectIdentity))
                        {
                            var basePathCommit = authoritativeBasePath == null
                                ? new BasePathRegistrationOutcome(true, null)
                                : await ApplyAuthoritativeBasePathAsync(
                                    audiobook,
                                    authoritativeBasePath,
                                    cancellationToken);
                            if (!basePathCommit.Success)
                            {
                                return false;
                            }

                            ApplyCommittedBasePath(audiobook, basePathCommit.Mutation);
                            if (ProbeCurrentPublication(registrationLease)
                                != RegistrationPublicationMatchOutcome.Mismatch)
                            {
                                return await CompleteRegisteredPublicationAsync(
                                    audiobook,
                                    registrationLease,
                                    basePathCommit.Mutation);
                            }

                            await RollbackPublishedGenerationIfStaleAsync(
                                audiobook,
                                registrationLease,
                                basePathCommit.Mutation);
                            return false;
                        }

                        var refresh = authoritativeBasePath == null
                            ? new BasePathRegistrationOutcome(
                                await RefreshPhysicalGenerationAsync(
                                    audiobook,
                                    existingFile.Id,
                                    existingFile.PhysicalObjectIdentity,
                                    registrationLease,
                                    source,
                                    cancellationToken),
                                null)
                            : await RefreshPhysicalGenerationWithBasePathAsync(
                                audiobook,
                                existingFile.Id,
                                existingFile.PhysicalObjectIdentity,
                                registrationLease,
                                authoritativeBasePath,
                                source,
                                cancellationToken);
                        if (!refresh.Success)
                        {
                            return false;
                        }

                        ApplyCommittedBasePath(audiobook, refresh.Mutation);
                        if (ProbeCurrentPublication(registrationLease)
                            != RegistrationPublicationMatchOutcome.Mismatch)
                        {
                            return await CompleteRegisteredPublicationAsync(
                                audiobook,
                                registrationLease,
                                refresh.Mutation);
                        }

                        await RollbackPublishedGenerationIfStaleAsync(
                            audiobook,
                            registrationLease,
                            refresh.Mutation);
                        return false;
                    }

                default:
                    return false;
            }
        }

        return false;
    }

    private async Task<bool> CompleteRegisteredPublicationAsync(
        Audiobook audiobook,
        IAudiobookFileRegistrationLease registrationLease,
        AudiobookBasePathMutation? basePathMutation)
    {
        var completion = registrationLease.CompletePublication();
        if (completion is not (
                RegistrationPublicationCompletion.Completed or
                RegistrationPublicationCompletion.CommittedCleanupPending))
        {
            return false;
        }

        var publicationMatch = ProbeCurrentPublication(registrationLease);
        if (publicationMatch == RegistrationPublicationMatchOutcome.Match)
        {
            return true;
        }
        if (publicationMatch == RegistrationPublicationMatchOutcome.Unavailable)
        {
            // The ownership row and publication journal are already durably committed.
            // Temporary storage unavailability is not proof that the namespace changed;
            // preserve the claim for startup reconciliation instead of rolling it back.
            return true;
        }

        await RollbackPublishedGenerationIfStaleAsync(
            audiobook,
            registrationLease,
            basePathMutation);
        return false;
    }

    public Task RollbackPublishedGenerationIfStaleAsync(
        Audiobook audiobook,
        IAudiobookFileRegistrationLease registrationLease) =>
        RollbackPublishedGenerationIfStaleAsync(
            audiobook,
            registrationLease,
            basePathMutation: null);

    private static RegistrationPublicationMatchOutcome ProbeCurrentPublication(
        IAudiobookFileRegistrationLease registrationLease) =>
        registrationLease is IAudiobookFileRegistrationPublicationProbe probe
            ? probe.ProbeCurrentPublication()
            : registrationLease.MatchesCurrentPublication()
                ? RegistrationPublicationMatchOutcome.Match
                : RegistrationPublicationMatchOutcome.Mismatch;

    private async Task RollbackPublishedGenerationIfStaleAsync(
        Audiobook audiobook,
        IAudiobookFileRegistrationLease registrationLease,
        AudiobookBasePathMutation? basePathMutation)
    {
        ArgumentNullException.ThrowIfNull(audiobook);
        ArgumentNullException.ThrowIfNull(registrationLease);
        if (ProbeCurrentPublication(registrationLease)
            != RegistrationPublicationMatchOutcome.Mismatch)
        {
            return;
        }

        var ownership = await CheckAudiobookFileOwnershipAsync(
            audiobook,
            registrationLease.PublicPath,
            basePathMutation?.ResultingBasePath
                ?? Path.GetDirectoryName(registrationLease.PublicPath),
            CancellationToken.None);
        var existingFile = ownership.Outcome
                == AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook
            ? ownership.ExistingFile
            : null;
        if (existingFile == null
            || string.IsNullOrWhiteSpace(existingFile.PhysicalObjectIdentity)
            || !registrationLease.MatchesPhysicalObjectIdentity(
                existingFile.PhysicalObjectIdentity))
        {
            return;
        }

        var rolledBack = await filesystemMutationCoordinator.ExecuteExclusiveAsync(
            globalToken => audiobookOperationCoordinator.ExecuteExclusiveAsync(
                audiobook.Id,
                _ => DeletePhysicalGenerationClaimCoreAsync(
                    existingFile.Id,
                    audiobook.Id,
                    existingFile.Path,
                    existingFile.PhysicalObjectIdentity,
                    basePathMutation),
                globalToken),
            CancellationToken.None);
        if (!rolledBack)
        {
            throw new InvalidOperationException(
                "A stale imported physical-generation claim could not be rolled back.");
        }

        if (basePathMutation != null)
        {
            audiobook.BasePath = basePathMutation.ExpectedCurrentBasePath;
        }
    }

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

    private static void ApplyCommittedBasePath(
        Audiobook audiobook,
        AudiobookBasePathMutation? mutation)
    {
        if (mutation != null)
        {
            audiobook.BasePath = mutation.ResultingBasePath;
        }
    }
}
