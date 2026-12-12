using Listenarr.Application.Common;
using Listenarr.Application.Common.Exceptions;
using Listenarr.Domain.Common;
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Api.Features.Library;

public sealed partial class LibraryMoveWorkflow
{
    private async Task<IActionResult> EnqueuePhysicalAsync(
        int id,
        LibraryController.MoveRequest request,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var recovery = await _moveQueueService!.GetRecoveryStateForAudiobookAsync(
            id,
            cancellationToken);
        if (recovery.BlocksFilesystemMutation)
        {
            return MoveRecoveryConflict(recovery);
        }

        try
        {
            using var scope = _scopeFactory.CreateScope();
            var rootFolderService = scope.ServiceProvider.GetRequiredService<IRootFolderService>();
            var rootFolders = await rootFolderService.GetAllAsync();
            ApplicationSettings? settings = null;
            if (rootFolders.Count == 0)
            {
                var configService = scope.ServiceProvider.GetRequiredService<IConfigurationService>();
                settings = await configService.GetApplicationSettingsAsync();
            }
            var directoryIdentityResolver = scope.ServiceProvider
                .GetRequiredService<IDirectoryObjectIdentityResolver>();
            var storageHealthResolver = scope.ServiceProvider
                .GetRequiredService<IRootFolderStorageHealthResolver>();
            cancellationToken.ThrowIfCancellationRequested();

            var allowedMoveRoots = new List<MoveRootBoundary>();
            var unavailableManagedRoots = new List<UnavailableManagedMoveRoot>();
            // RootFolders are the authoritative managed-storage boundaries. OutputPath is
            // retained only as a legacy fallback for databases that have not configured
            // any root folders yet; otherwise stale cross-host OutputPath values must not
            // grant independent filesystem mutation authority.
            var normalizedOutputPath = rootFolders.Count == 0
                ? TryNormalizeMoveRoot(settings?.OutputPath, "legacy configured output path")
                : null;
            _ = await AddAllowedMoveRootAsync(
                allowedMoveRoots,
                normalizedOutputPath,
                FileSystemCaseSensitivityMode.Auto,
                directoryIdentityResolver,
                cancellationToken);

            string? defaultRootPath = null;
            foreach (var rootFolder in rootFolders)
            {
                var normalizedRootPath = TryNormalizeMoveRoot(
                    rootFolder.Path,
                    $"root folder {rootFolder.Id}");
                if (normalizedRootPath == null)
                {
                    unavailableManagedRoots.Add(new UnavailableManagedMoveRoot(
                        rootFolder,
                        CanonicalPath: null));
                    continue;
                }

                var rootAvailable = await AddAllowedMoveRootAsync(
                    allowedMoveRoots,
                    normalizedRootPath,
                    rootFolder.CaseSensitivityMode,
                    directoryIdentityResolver,
                    cancellationToken,
                    RootFolderPathSemantics.ResolvePersisted(rootFolder),
                    isManagedRoot: true,
                    managedRootFolderId: rootFolder.Id);
                if (!rootAvailable)
                {
                    unavailableManagedRoots.Add(new UnavailableManagedMoveRoot(
                        rootFolder,
                        normalizedRootPath));
                    continue;
                }
                if (rootFolder.IsDefault && defaultRootPath == null)
                {
                    defaultRootPath = normalizedRootPath;
                }
            }

            if (allowedMoveRoots.Count == 0)
            {
                return DestinationValidationResult(
                    "destination_path_outside_roots",
                    "DestinationPath must be inside a configured root folder or output path");
            }

            var destinationIsRooted = Path.IsPathRooted(request.DestinationPath!);
            var relativeMoveBase = normalizedOutputPath
                ?? defaultRootPath
                ?? allowedMoveRoots.FirstOrDefault()?.Path;
            if (!destinationIsRooted && string.IsNullOrEmpty(relativeMoveBase))
            {
                return DestinationValidationResult(
                    "destination_path_requires_root",
                    "DestinationPath requires a configured root folder or output path");
            }

            var destinationCandidate = destinationIsRooted
                ? request.DestinationPath!
                : FileUtils.CombineWithOptionalBase(relativeMoveBase, request.DestinationPath!);
            if (!FileUtils.TryNormalizeUserProvidedDirectoryPathForCurrentOs(
                    destinationCandidate,
                    out var final,
                    out var validationReason,
                    rejectParentTraversal: true))
            {
                return DestinationValidationResult(
                    "destination_path_invalid",
                    $"DestinationPath is invalid: {validationReason}",
                    destinationCandidate);
            }

            if (!_fileSystem.TryValidateMutationTarget(
                    final,
                    allowedMoveRoots.Select(root => root.Path),
                    out final,
                    out var finalReason))
            {
                _logger.LogWarning(
                    "Blocked move destination for audiobook {AudiobookId}: {Destination}. Reason: {Reason}",
                    id,
                    final,
                    finalReason);
                return DestinationValidationResult(
                    "destination_path_outside_roots",
                    "DestinationPath must be inside a configured root folder or output path",
                    final);
            }

            var targetBoundary = FindAllowedMoveRoot(final, allowedMoveRoots);

            if (targetBoundary == null
                || UnavailableManagedRootOutranksTargetBoundary(
                    final,
                    targetBoundary,
                    unavailableManagedRoots))
            {
                return DestinationValidationResult(
                    "destination_filesystem_identity_unavailable",
                    "Destination filesystem identity is unavailable.",
                    final);
            }
            if (targetBoundary.ManagedRootFolderId is int targetRootFolderId)
            {
                var targetRootFolder = rootFolders.First(root => root.Id == targetRootFolderId);
                var targetStorage = await storageHealthResolver.ResolveAsync(
                    targetRootFolder,
                    cancellationToken);
                if (!targetStorage.CanPublishAdditively)
                {
                    return DestinationValidationResult(
                        "destination_file_publication_unavailable",
                        targetStorage.Message
                            ?? "Destination root does not currently allow new file publication.",
                        final);
                }
            }

            var targetParent = Path.GetDirectoryName(final);
            if (string.IsNullOrEmpty(targetParent))
            {
                return DestinationValidationResult(
                    "destination_path_invalid",
                    "DestinationPath must identify a directory below a filesystem root.",
                    final);
            }

            var nearestTargetAncestor = TryFindNearestExistingDirectory(targetParent);
            var ancestorReason = "No existing target ancestor is available.";
            if (string.IsNullOrWhiteSpace(nearestTargetAncestor)
                || !_fileSystem.TryValidateMutationTarget(
                    final,
                    [nearestTargetAncestor],
                    out final,
                    out ancestorReason))
            {
                _logger.LogWarning(
                    "Blocked move destination for audiobook {AudiobookId}: {Destination}. Reason: {Reason}",
                    id,
                    final,
                    ancestorReason);
                return DestinationValidationResult(
                    "destination_parent_unavailable",
                    "Target parent path is unavailable",
                    final);
            }

            var targetIdentity = PathIdentitySnapshot.FromResolution(
                targetBoundary.Semantics,
                targetBoundary.CaseSensitivityMode,
                targetBoundary.Path,
                final);
            var deleteEmptySource = request.DeleteEmptySource ?? true;
            var jobId = await _audiobookOperationCoordinator.ExecuteExclusiveAsync(
                id,
                async lockedToken =>
                {
                    var recovery = await _moveQueueService!.GetRecoveryStateForAudiobookAsync(
                        id,
                        lockedToken);
                    if (recovery.BlocksFilesystemMutation)
                    {
                        throw new MoveRecoveryConflictException(recovery);
                    }

                    using var authoritativeScope = _scopeFactory.CreateScope();
                    var authoritativeRepository = authoritativeScope.ServiceProvider
                        .GetRequiredService<IAudiobookRepository>();
                    var manifestService = authoritativeScope.ServiceProvider
                        .GetRequiredService<IMoveSourcePlanService>();
                    var currentAudiobook = await authoritativeRepository
                        .GetPathReferenceSnapshotAsync(id, lockedToken)
                        ?? throw new ApplicationNotFoundException(
                            "audiobook_not_found",
                            "Audiobook not found");
                    var manifest = await manifestService.BuildPlanAsync(
                        currentAudiobook,
                        lockedToken);
                    var configuredManagedSourceRoot = FindConfiguredManagedSourceRoot(
                        manifest.SourceRoot,
                        manifest.SourceIdentity,
                        rootFolders);
                    if (UnavailableManagedRootOutranksSourceBoundary(
                            manifest.SourceRoot,
                            manifest.SourceIdentity,
                            configuredManagedSourceRoot,
                            unavailableManagedRoots))
                    {
                        throw new ApplicationValidationException(
                            "source_filesystem_authority_unavailable",
                            "Source root path or case-sensitivity authority is unavailable or changed.");
                    }

                    var sourceManagedBoundary = configuredManagedSourceRoot == null
                        ? null
                        : FindExactManagedMoveRoot(
                            configuredManagedSourceRoot,
                            allowedMoveRoots);
                    if (configuredManagedSourceRoot != null
                        && (sourceManagedBoundary == null
                            || sourceManagedBoundary.Semantics.Syntax
                                != manifest.SourceIdentity.Syntax
                            || sourceManagedBoundary.Semantics.CaseSensitivity
                                != manifest.SourceIdentity.CaseSensitivity
                            || !FileSystemPathIdentity.IsSameOrInside(
                                manifest.SourceIdentity.BoundaryPath,
                                sourceManagedBoundary.Path,
                                sourceManagedBoundary.Semantics)))
                    {
                        throw new ApplicationValidationException(
                            "source_filesystem_authority_unavailable",
                            "Source root path or case-sensitivity authority is unavailable or changed.");
                    }
                    var sourceStorage = await ResolveReadableSourceStorageAsync(
                        sourceManagedBoundary,
                        rootFolders,
                        storageHealthResolver,
                        lockedToken);

                    if (!string.IsNullOrWhiteSpace(request.SourcePath))
                    {
                        if (!FileUtils.TryNormalizeUserProvidedDirectoryPathForCurrentOs(
                                request.SourcePath,
                                out var expectedSourceFull,
                                out var expectedSourceReason,
                                rejectParentTraversal: true))
                        {
                            throw new ApplicationValidationException(
                                "source_path_invalid",
                                $"SourcePath is invalid: {expectedSourceReason}");
                        }

                        if (string.IsNullOrWhiteSpace(currentAudiobook.BasePath)
                            || !SourceStateMatches(
                                currentAudiobook.BasePath,
                                expectedSourceFull,
                                manifest.SourceIdentity.Semantics))
                        {
                            throw new ApplicationConflictException(
                                "source_path_changed",
                                "The audiobook source path changed. Refresh and try again.");
                        }
                    }

                    // A configured library owns the placement contract. Keep the
                    // physical manifest rooted at its tracked files, and map that
                    // coordinate relative to the requested logical destination.
                    // A flat shared-root layout is still a logical placement;
                    // its manifest remains limited to this audiobook's files.
                    // External sources and missing legacy placement retain
                    // their established explicit repair behavior.
                    MovePlacementCoordinates? placement = null;
                    var physicalTarget = final;
                    if (sourceManagedBoundary != null
                        && !string.IsNullOrWhiteSpace(currentAudiobook.BasePath))
                    {
                        if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                                currentAudiobook.BasePath, out var canonicalPlacement, out _)
                            || !FileSystemPathIdentity.IsSameOrInside(
                                canonicalPlacement, sourceManagedBoundary.Path,
                                sourceManagedBoundary.Semantics))
                        {
                            throw new ApplicationValidationException(
                                "move_placement_invalid",
                                "The stored audiobook directory crosses its tracked filesystem boundary. Repair placement before moving.");
                        }
                        placement = new MovePlacementCoordinates(currentAudiobook.BasePath, final);
                        if (!placement.TryMapPhysicalTarget(
                                manifest.SourceRoot, manifest.SourceIdentity.Semantics,
                                targetIdentity.Semantics, out physicalTarget)
                            || FindAllowedMoveRoot(physicalTarget, allowedMoveRoots) != targetBoundary
                            || UnavailableManagedRootOutranksTargetBoundary(
                                physicalTarget, targetBoundary, unavailableManagedRoots)
                            || !_fileSystem.TryValidateMutationTarget(
                                physicalTarget, [targetBoundary.Path], out physicalTarget, out _))
                        {
                            throw new ApplicationValidationException(
                                "move_placement_invalid",
                                "The audiobook's physical move destination cannot be mapped safely within the requested library boundary.");
                        }
                    }

                    if (AreSameMoveEndpoint(
                            manifest.SourceRoot,
                            manifest.SourceIdentity,
                            physicalTarget,
                            targetIdentity))
                    {
                        throw new ApplicationValidationException(
                            "identical_move_endpoint",
                            "Source and target paths are identical; nothing to move.");
                    }

                    var effectiveDeleteEmptySource = deleteEmptySource;
                    if (effectiveDeleteEmptySource
                        && sourceManagedBoundary != null
                        && FileSystemPathIdentity.AreEquivalent(
                            manifest.SourceRoot,
                            sourceManagedBoundary.Path,
                            sourceManagedBoundary.Semantics))
                    {
                        effectiveDeleteEmptySource = false;
                        _logger.LogInformation(
                            "Disabled empty-source deletion for audiobook {AudiobookId} because the source is the managed library root {SourceRoot}",
                            id,
                            LogRedaction.SanitizeFilePath(sourceManagedBoundary.Path));
                    }

                    string? sourceCleanupBoundary = null;
                    if (effectiveDeleteEmptySource)
                    {
                        if (sourceManagedBoundary != null)
                        {
                            sourceCleanupBoundary = sourceManagedBoundary.Path;
                        }
                        else
                        {
                            var cleanupBoundary = await _cleanupBoundaryResolver.ResolveAsync(
                                manifest.SourceRoot,
                                physicalTarget,
                                rootFolders,
                                cancellationToken: lockedToken);
                            sourceCleanupBoundary = cleanupBoundary.Boundary;
                            if (!cleanupBoundary.IsAvailable)
                            {
                                sourceCleanupBoundary = Path.GetDirectoryName(
                                    manifest.SourceRoot);
                                _logger.LogWarning(
                                    "Move for audiobook {AudiobookId} has no broader safe source cleanup boundary: {Reason}. Falling back to the source parent boundary.",
                                    id,
                                    cleanupBoundary.Reason ?? "boundary unavailable");
                            }
                            else
                            {
                                _logger.LogInformation(
                                    "Resolved {BoundaryKind} source cleanup boundary {Boundary} for audiobook {AudiobookId}",
                                    cleanupBoundary.Kind,
                                    LogRedaction.SanitizeFilePath(sourceCleanupBoundary),
                                    id);
                            }
                        }
                    }

                    // MoveJob.SourceCleanupBoundary persists only the path/config
                    // boundary. Each execution attempt pins that boundary live before any
                    // mutation; no persisted directory object identity is required.
                    // Keep the managed root path even when ancestor cleanup is disabled;
                    // DeleteEmptySource remains the independent switch that authorizes
                    // directory retirement.
                    var persistedSourceBoundary = sourceCleanupBoundary
                        ?? sourceManagedBoundary?.Path;

                    var sourceCleanupAuthorization = _sourceCleanupPolicyResolver == null
                        ? new MoveSourceCleanupAuthorization(
                            MoveSourceCleanupMode.RetainSource,
                            sourceManagedBoundary?.ManagedRootFolderId,
                            null,
                            targetBoundary.ManagedRootFolderId,
                            null,
                            sourceManagedBoundary != null
                                && FileSystemPathIdentity.AreEquivalent(
                                    manifest.SourceRoot,
                                    sourceManagedBoundary.Path,
                                    sourceManagedBoundary.Semantics),
                            "Source files will be retained because verified cleanup policy resolution is unavailable.")
                        : await _sourceCleanupPolicyResolver.ResolveAsync(
                            manifest.SourceRoot,
                            physicalTarget,
                            lockedToken);
                    (sourceCleanupAuthorization, var forceCopyAndRetainSource, effectiveDeleteEmptySource) =
                        ApplySourceStorageCapabilities(
                            sourceCleanupAuthorization,
                            sourceStorage,
                            effectiveDeleteEmptySource);

                    return await _moveQueueService!.EnqueueMoveAsync(
                        new MoveEnqueueCommand(
                            id,
                            manifest.SourceRoot,
                            manifest.SourceIdentity,
                            manifest.Entries,
                            physicalTarget,
                            targetIdentity,
                            effectiveDeleteEmptySource,
                            persistedSourceBoundary,
                            SourceCleanupMode: sourceCleanupAuthorization.Mode,
                            SourceRootFolderId: sourceCleanupAuthorization.SourceRootFolderId,
                            SourcePolicyRevision: sourceCleanupAuthorization.SourcePolicyRevision,
                            TargetRootFolderId: sourceCleanupAuthorization.TargetRootFolderId,
                            TargetPolicyRevision: sourceCleanupAuthorization.TargetPolicyRevision,
                            SourceStorageContractRevision: sourceCleanupAuthorization.SourceStorageContractRevision,
                            TargetStorageContractRevision: sourceCleanupAuthorization.TargetStorageContractRevision,
                            ForceCopyAndRetainSource: forceCopyAndRetainSource,
                            Placement: placement),
                        lockedToken);
                },
                cancellationToken);

            return new AcceptedResult(
                string.Empty,
                new MoveEnqueuedResponse("Move enqueued", jobId, final));
        }
        catch (MoveRecoveryConflictException exception)
        {
            return MoveRecoveryConflict(exception.Recovery);
        }
        catch (PersistenceException ex)
        {
            _logger.LogError(
                ex,
                "Move queue persistence failed while enqueueing move job for audiobook {AudiobookId}",
                id);
            return MoveQueuePersistenceUnavailableResult();
        }
        catch (MoveRelocationConflictException ex)
        {
            _logger.LogWarning(
                ex,
                "Blocked move for audiobook {AudiobookId} during an active root folder relocation",
                id);
            return new ConflictObjectResult(new
            {
                message = "The move overlaps an active root folder relocation. Retry after the relocation completes.",
                code = "move_relocation_conflict"
            });
        }
        catch (ListenarrApplicationException ex)
        {
            return ToApplicationExceptionResult(ex);
        }
        catch (Exception ex) when (ex is not OperationCanceledException
            && ex is not OutOfMemoryException
            && ex is not StackOverflowException)
        {
            _logger.LogError(ex, "Failed to enqueue move job for audiobook {AudiobookId}", id);
            return new ObjectResult(new
            {
                message = "Failed to enqueue move job",
                code = "move_enqueue_failed"
            })
            {
                StatusCode = StatusCodes.Status500InternalServerError
            };
        }
    }
}
