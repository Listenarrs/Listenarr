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
using Listenarr.Domain.Common;
using Listenarr.Application.Common;
using Microsoft.Extensions.Logging;
namespace Listenarr.Application.Downloads.Import
{
    public partial class DownloadImportService(
        IFileNamingService fileNamingService,
        IMetadataService metadataService,
        IFileMover fileMover,
        IFilePublicationSourceCapability filePublicationSourceCapability,
        IAudiobookFileService audiobookFileService,
        IArchiveExtractor archiveExtractor,
        IConfigurationService configurationService,
        IRootFolderService rootFolderService,
        ImportDestinationPlanner destinationPlanner,
        IFileSystemSemanticsResolver semanticsResolver,
        ArchiveImportExtractor archiveImportExtractor,
        IAudiobookRepository audiobookRepository,
        IFilesystemMutationCoordinator filesystemMutationCoordinator,
        IAudiobookOperationCoordinator audiobookOperationCoordinator,
        IFileRegistrationRecoveryService fileRegistrationRecoveryService,
        IMoveQueueService moveQueueService,
        ILibraryDirectoryOwnershipStore directoryOwnershipStore,
        ILogger<DownloadImportService> logger,
        IFilePublicationCapabilityResolver? filePublicationCapabilityResolver = null,
        ICompatibilitySourceCleanupCoordinator? compatibilitySourceCleanupCoordinator = null,
        IImportFinalizationService? replacement = null)
        : IDownloadImportService
    {
        private async Task<List<ImportResult>> ImportDownloadFilesCoreAsync(
            Audiobook audiobook,
            List<string> files,
            CancellationToken ct,
            DownloadImportOptions? options,
            IReadOnlyList<FileRegistrationRecoveryReceipt> recoveryReceipts,
            Guid compatibilityBatchId)
        {
            if (string.IsNullOrEmpty(audiobook.BasePath))
            {
                throw new InvalidOperationException($"Audiobook {audiobook.Id} basePath cannot be empty or null");
            }

            var (remainingFiles, recoveredResults) = await ConsumeRecoveredImportsAsync(
                files,
                recoveryReceipts,
                options?.ForceCopyAndRetainSource == true,
                ct);
            files = remainingFiles;
            if (files.Count == 0)
            {
                return recoveredResults;
            }

            var settings = await configurationService.GetApplicationSettingsAsync();
            var expectedBasePath = audiobook.BasePath;
            var destinationResolution = await ResolveDestinationResolutionAsync(
                expectedBasePath,
                ct);
            var destinationSemantics = destinationResolution.Semantics;
            var normalizedBasePath = NormalizeAuthoritativeBasePath(
                expectedBasePath,
                destinationResolution);
            // The live semantics resolver canonicalizes the same directory, including
            // Windows short-name aliases. A lexical equivalence check would reject
            // those supported aliases. Persist only via the expected-source update.
            var destinationOwnershipBoundary = await ResolveDestinationOwnershipBoundaryAsync(
                normalizedBasePath,
                destinationResolution,
                ct);
            if (!string.Equals(expectedBasePath, normalizedBasePath, StringComparison.Ordinal))
            {
                var updated = await audiobookRepository.TryUpdateBasePathAsync(
                    audiobook.Id,
                    expectedBasePath,
                    normalizedBasePath,
                    ct);
                if (!updated)
                {
                    throw new InvalidOperationException(
                        "The audiobook base path changed while the import destination was being resolved.");
                }

                audiobook.BasePath = normalizedBasePath;
            }

            try
            {
                var completedFileAction = settings.CompletedFileAction;
                var forceCopyAndRetainSource = options?.ForceCopyAndRetainSource == true;
                var operationScope = forceCopyAndRetainSource
                    ? "download-import-retain-source" : "download-import";

                if (settings.ExtractArchives || options?.ForceArchiveExtraction == true)
                {
                    var archives = files
                        .Where(archiveExtractor.IsArchive)
                        .Where(file => !FileUtils.IsBlacklistedFile(file, settings.ImportBlacklistExtensions))
                        .ToList();
                    files = [.. files.Where(file => !archives.Contains(file))];
                    files.AddRange(await archiveImportExtractor.ExtractAsync(archives));
                    if (archives.Count > 0 && completedFileAction == FileAction.HardlinkCopy)
                    {
                        completedFileAction = FileAction.Copy;
                        logger.LogWarning($"Audiobook {audiobook.Id} contains archives thus Hard link mode is impossible: Completed action switched to copy");
                    }
                }

                var results = recoveredResults;
                var candidateFiles = files.Where(file => !FileUtils.IsBlacklistedFile(file, settings.ImportBlacklistExtensions)).ToList();
                var sourceRootPath = FileUtils.GetCommonDirectory(candidateFiles);
                FileSystemPathSemantics? sourceSemantics = null;
                var sourcePathComparer = StringComparer.Ordinal;
                if (!string.IsNullOrWhiteSpace(sourceRootPath))
                {
                    sourceSemantics = await ResolvePathSemanticsAsync(
                        sourceRootPath,
                        "Source filesystem identity is unavailable.",
                        ct);
                    sourcePathComparer = sourceSemantics.Value.Comparer;
                }
                var sourceFiles = candidateFiles.Distinct(sourcePathComparer).ToList();
                var companionSourceRoots = ImportCompanionDestinationResolver.ResolveRoots(sourceFiles, archiveImportExtractor.ExtractionRoots, sourceSemantics);
                var plannedAudioFiles = MultiFileImportPlanner.BuildPlans(
                    sourceFiles.Where(FileUtils.IsAudioFile).Select(f => (f, (string?)null)),
                    sourcePathComparer);
                var planByPath = plannedAudioFiles.ToDictionary(p => p.FullPath, sourcePathComparer);
                var diskNumbersForNaming = MultiFileImportPlanner.BuildStableNamingNumbers(plannedAudioFiles, p => p.DiskNumberHint, sourcePathComparer);
                var chapterNumbersForNaming = MultiFileImportPlanner.BuildStableNamingNumbers(plannedAudioFiles, p => p.ChapterNumberHint, sourcePathComparer);
                var isMultiFileBatch = plannedAudioFiles.Count > 1;
                var usedDestinations = new HashSet<string>(destinationSemantics.Comparer);
                var orderedFiles = plannedAudioFiles.Select(p => p.FullPath)
                    .Concat(sourceFiles.Where(f => !planByPath.ContainsKey(f)))
                    .ToList();
                var compatibilityBatchManifest =
                    completedFileAction == FileAction.Move && orderedFiles.Count > 0
                        ? CompatibilityBatchManifest.Create(orderedFiles)
                        : (CompatibilityBatchManifest?)null;

                try
                {
                    // Decide before publishing any chapter. Keep the source proof paired
                    // with the metadata so publication verifies the same file we inspected.
                    var inspected = new Dictionary<string, (FilePublicationSourceProof Proof, AudioMetadata? Metadata)>(sourcePathComparer);
                    var profile = audiobook.QualityProfile;
                    // Only the worker has a durable job to journal a replacement. Standalone
                    // publication and recovery calls must never retire an existing release.
                    var replacing = options?.ProcessingJob != null && plannedAudioFiles.Count > 0 &&
                        audiobook.Files is { Count: > 0 } && recoveredResults.Count == 0;
                    var upgrades = new List<UpgradeFile>();
                    var originals = new List<UpgradeFile>();
                    if (ResolveBestExistingQuality(audiobook, profile) is { } existing)
                    {
                        foreach (var chapter in plannedAudioFiles)
                        {
                            var source = chapter.FullPath;
                            try
                            {
                                ct.ThrowIfCancellationRequested();
                                var proof = await ResolvePublishableSourceProofAsync(source, ct);
                                if (!proof.HasValue)
                                {
                                    results.Add(ImportResult.ImportFailure(completedFileAction, source, audiobook.BasePath ?? normalizedBasePath));
                                    return results;
                                }

                                var metadata = settings.EnableMetadataProcessing
                                    ? await metadataService.ExtractFileMetadataAsync(source)
                                    : null;
                                var candidate = ImportQualityEvaluator.FromMetadata(metadata, source);
                                if (!ImportQualityEvaluator.IsAcceptable(candidate, existing, profile) &&
                                    (!replacing || metadata?.BitRate > 0 && existing.BitrateBitsPerSecond > 0 && profile?.Qualities is not { Count: > 0 }))
                                {
                                    var reason = $"Batch skipped because candidate quality '{ImportQualityEvaluator.Describe(candidate, profile)}' " +
                                        $"is not better than existing '{ImportQualityEvaluator.Describe(existing, profile)}'";
                                    logger.LogInformation("Skipping import for audiobook {AudiobookId}: {Reason}", audiobook.Id, reason);
                                    results.AddRange(orderedFiles.Select(path => ImportResult.QualitySkip(reason, path)));
                                    return results;
                                }

                                inspected[source] = (proof.Value, metadata);
                            }
                            catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
                            {
                                results.Add(ImportResult.Exception(exception, source));
                                return results;
                            }
                        }
                    }

                    if (replacing)
                    {
                        originals = await InspectOriginalsAsync(audiobook, settings.EnableMetadataProcessing, ct);
                        if (inspected.Count == 0 || inspected.Values.Any(x => x.Metadata == null))
                            throw Review("Cannot verify incoming audio.");
                        if (!IsCompleteUpgrade(originals.Select(x => x.Metadata).ToArray(),
                            inspected.Values.Select(x => x.Metadata!).ToArray(), profile))
                        {
                            return orderedFiles.Select(path => ImportResult.QualitySkip(
                                "Batch skipped because the entire release is not a strict quality upgrade", path)).ToList();
                        }
                        if (options?.ProcessingJob == null || replacement == null)
                            throw Review("A recoverable download job is required for release replacement.");
                    }

                    foreach (var file in orderedFiles)
                    {
                        if (replacing && !FileUtils.IsAudioFile(file)) continue;
                        var fileSourceSemantics = sourceSemantics
                            ?? await ResolvePathSemanticsAsync(
                                file,
                                "Source filesystem identity is unavailable.",
                                ct);
                        if (!FileUtils.IsAudioFile(file))
                        {
                            var hasSuccessfulAudioImport = results.Any(r => r.Success && !string.IsNullOrWhiteSpace(r.FinalPath) && !string.IsNullOrWhiteSpace(r.SourcePath) && FileUtils.IsAudioFile(r.SourcePath!));
                            if (!hasSuccessfulAudioImport || string.IsNullOrWhiteSpace(audiobook.BasePath))
                            {
                                results.Add(ImportResult.Skipped(
                                    "No successful audio import in batch",
                                    file));
                                logger.LogDebug("ImportFilesFromDirectory: Skipping companion file {File} because no successful audio import was recorded for the batch", file);
                                continue;
                            }

                            try
                            {
                                var companionPlaced = ImportCompanionDestinationResolver.TryResolveRelativeDestination(companionSourceRoots, file, audiobook.BasePath, results, fileSourceSemantics, destinationSemantics, out var relativePath);
                                if (!companionPlaced || !destinationPlanner.TryResolve(audiobook.BasePath, relativePath, destinationSemantics, out var destination))
                                {
                                    results.Add(companionPlaced ? ImportResult.ImportFailure(completedFileAction, file, audiobook.BasePath) : ImportResult.Skipped($"Companion file {Path.GetFileName(file)} has no destination inside the audiobook folder: it came from neither the batch's source directory nor an archive, and no audio file was imported from its own directory"));
                                    logger.LogWarning("Companion import not placed inside the audiobook base path. Audiobook {AudiobookId}, Source {Source}, Placed {Placed}, Relative {Relative}, BasePath {BasePath}", audiobook.Id, file, companionPlaced, relativePath, audiobook.BasePath);
                                    continue;
                                }

                                var sourceProof =
                                    await ResolvePublishableSourceProofAsync(
                                        file,
                                        ct);
                                if (!sourceProof.HasValue)
                                {
                                    results.Add(ImportResult.ImportFailure(completedFileAction, file, destination));
                                    continue;
                                }
                                var destinationReservation = await destinationPlanner.PlanIdempotentOrUniqueAsync(
                                    sourceProof.Value,
                                    destination,
                                    usedDestinations,
                                    destinationSemantics,
                                    ct);
                                destination = destinationReservation.Path;
                                var companionPublication =
                                    await PerformOwnedFileActionAsync(
                                        completedFileAction,
                                        file,
                                        destination,
                                        destinationOwnershipBoundary,
                                        destinationSemantics,
                                        FileMoveOperationIdentity.CreateForPaths(
                                            operationScope,
                                            audiobook.Id,
                                            completedFileAction,
                                            file,
                                            fileSourceSemantics,
                                            sourceProof.Value,
                                            destination,
                                            destinationSemantics),
                                        sourceProof.Value,
                                        audiobook.Id,
                                        compatibilityBatchId,
                                        compatibilityBatchManifest,
                                        forceCopyAndRetainSource,
                                        ct);
                                if (companionPublication == null)
                                {
                                    results.Add(ImportResult.ImportFailure(completedFileAction, file, destination));
                                    continue;
                                }

                                ImportDestinationPlanner.Commit(destinationReservation, usedDestinations);
                                results.Add(ImportResult.ImportSuccess(
                                    completedFileAction,
                                    companionPublication.EffectiveAction,
                                    companionPublication.SourceDisposition
                                        == FilePublicationSourceDisposition.Retained
                                            ? ImportSourceDisposition.Retained
                                            : companionPublication.SourceDisposition
                                                == FilePublicationSourceDisposition.Retired
                                                    ? ImportSourceDisposition.Retired
                                                    : ImportSourceDisposition.Unchanged,
                                    file,
                                    destination,
                                    warningCode: companionPublication.ReasonCode,
                                    message: companionPublication.Message));
                            }
                            catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
                            {
                                results.Add(ImportResult.Exception(exception, file));
                                logger.LogWarning(exception, $"Failed companion-file import {file}");
                            }
                            continue;
                        }

                        try
                        {
                            var alreadyInspected = inspected.TryGetValue(file, out var inspection);
                            var sourceProof = alreadyInspected
                                ? inspection.Proof
                                : await ResolvePublishableSourceProofAsync(file, ct);
                            if (!sourceProof.HasValue)
                            {
                                results.Add(ImportResult.ImportFailure(
                                    completedFileAction,
                                    file,
                                    audiobook.BasePath ?? normalizedBasePath));
                                continue;
                            }

                            planByPath.TryGetValue(file, out var plan);
                            diskNumbersForNaming.TryGetValue(file, out var namingDiskNumber);
                            chapterNumbersForNaming.TryGetValue(file, out var namingChapterNumber);
                            var candidateMetadata = alreadyInspected
                                ? inspection.Metadata
                                : settings.EnableMetadataProcessing ? await metadataService.ExtractFileMetadataAsync(file) : null;

                            string destDirForFile = audiobook.BasePath ?? normalizedBasePath;
                            var effectiveDiskNumber = namingDiskNumber > 0 ? namingDiskNumber : (candidateMetadata?.DiscNumber ?? plan?.DiskNumberHint);
                            var effectiveChapterNumber = namingChapterNumber > 0 ? namingChapterNumber : (candidateMetadata?.TrackNumber ?? plan?.ChapterNumberHint);
                            if (isMultiFileBatch)
                            {
                                effectiveDiskNumber ??= effectiveChapterNumber;
                                effectiveChapterNumber ??= effectiveDiskNumber;
                            }

                            // Keep collision reservations in this workflow: automatic
                            // retries must reuse the same content-proven destination.
                            var filename = AudiobookDestinationPlanner.RenderFile(
                                settings, fileNamingService, audiobook,
                                Path.GetExtension(file), isMultiFileBatch,
                                media: candidateMetadata, diskNumber: effectiveDiskNumber,
                                chapterNumber: effectiveChapterNumber, fallbackTitle: Path.GetFileNameWithoutExtension(file));

                            if (!destinationPlanner.TryResolve(destDirForFile, filename, destinationSemantics, out var destination))
                            {
                                results.Add(ImportResult.ImportFailure(completedFileAction, file, destDirForFile));
                                logger.LogWarning("Blocked audio import outside audiobook base path. Audiobook {AudiobookId}, Source {Source}, Filename {Filename}, BasePath {BasePath}", audiobook.Id, file, filename, destDirForFile);
                                continue;
                            }

                            var requestedDestination = destination;
                            ImportDestinationReservation? destinationReservation = null;
                            AudiobookFileOwnershipCheckResult? ownership = null;
                            while (true)
                            {
                                destinationReservation = await destinationPlanner.PlanIdempotentOrUniqueAsync(
                                    sourceProof.Value,
                                    requestedDestination,
                                    usedDestinations,
                                    destinationSemantics,
                                    ct);
                                destination = destinationReservation.Path;
                                ownership = await audiobookFileService.CheckAudiobookFileOwnershipAsync(
                                    audiobook,
                                    destination,
                                    cancellationToken: ct);
                                if (ownership.Outcome is
                                    AudiobookFileOwnershipCheckOutcome.Available or
                                    AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook)
                                {
                                    // A byte-identical existing destination can be
                                    // adopted by this audiobook when no other owner
                                    // claims it. Content proof, not persisted kernel
                                    // identity, establishes idempotent publication.
                                    break;
                                }

                                if (!destinationReservation.ReusesExistingFile)
                                {
                                    results.Add(ImportResult.ImportFailure(
                                        completedFileAction,
                                        file,
                                        destination));
                                    logger.LogWarning(
                                        "Blocked audio import because destination ownership is unavailable. Audiobook {AudiobookId}, Source {Source}, Destination {Destination}, Outcome {Outcome}, Reason {Reason}",
                                        audiobook.Id,
                                        file,
                                        destination,
                                        ownership.Outcome,
                                        ownership.Reason);
                                    destinationReservation = null;
                                    break;
                                }

                                // An existing byte-identical suffix may legitimately
                                // belong to another audiobook. Exclude that occupied
                                // path and continue planning instead of turning a safe
                                // import into an ownership conflict.
                                usedDestinations.Add(destination);
                            }
                            if (destinationReservation == null || ownership == null)
                            {
                                continue;
                            }

                            if (replacing)
                            {
                                if (destinationReservation.ReusesExistingFile ||
                                    ownership.Outcome != AudiobookFileOwnershipCheckOutcome.Available)
                                    throw new InvalidOperationException("Replacement destination is occupied.");
                                upgrades.Add(new(file, destination, sourceProof.Value, candidateMetadata!));
                                ImportDestinationPlanner.Commit(destinationReservation, usedDestinations);
                                continue;
                            }

                            var operationId = FileMoveOperationIdentity.CreateForPaths(
                                operationScope,
                                audiobook.Id,
                                completedFileAction,
                                file,
                                fileSourceSemantics,
                                sourceProof.Value,
                                destination,
                                destinationSemantics);
                            var publicationPlan = await ResolvePublicationPlanAsync(
                                completedFileAction,
                                file,
                                destination,
                                sourceProof.Value,
                                compatibilityBatchId,
                                compatibilityBatchManifest,
                                forceCopyAndRetainSource,
                                ct);
                            if (!publicationPlan.IsAllowed)
                            {
                                results.Add(CreateBlockedImportResult(
                                    publicationPlan,
                                    file,
                                    destination));
                                continue;
                            }

                            var publicationFailure = await PrepareRegisterAndCompletePublicationAsync(
                                    publicationPlan,
                                    file,
                                    destination,
                                    destinationOwnershipBoundary,
                                    destinationSemantics,
                                    operationId,
                                    sourceProof.Value,
                                    audiobook,
                                    ownership,
                                    ct);
                            if (publicationFailure != null)
                            {
                                results.Add(publicationFailure);
                                continue;
                            }

                            ImportDestinationPlanner.Commit(
                                destinationReservation,
                                usedDestinations);
                            results.Add(ImportResult.ImportSuccess(
                                completedFileAction,
                                publicationPlan.EffectiveAction,
                                ToImportSourceDisposition(
                                    publicationPlan.SourceDisposition),
                                file,
                                destination,
                                wasRegisteredToAudiobook: true,
                                publicationPlan.ReasonCode,
                                publicationPlan.Message));
                        }
                        catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException))
                        {
                            results.Add(ImportResult.Exception(exception, file));
                            logger.LogWarning(exception, $"ImportFilesFromDirectory: Failed processing file in directory import: {file}");
                        }
                    }
                    if (replacing)
                    {
                        if (upgrades.Count != inspected.Count || results.Count != 0)
                            throw Review("Incomplete release plan. Existing files retained.");
                        await replacement!.ReplaceReleaseAsync(audiobook, options!.ProcessingJob!, upgrades, originals, ct);
                        return upgrades.Select(file => ImportResult.ImportSuccess(completedFileAction,
                            FileAction.Copy, ImportSourceDisposition.Retained, file.Source, file.Destination,
                            true, message: "Release upgraded. Original audio retained for recovery.")).ToList();
                    }
                }
                catch (Exception exception) when (exception is not (OperationCanceledException or OutOfMemoryException or StackOverflowException or Listenarr.Application.Common.Exceptions.ApplicationConflictException))
                {
                    results.Add(ImportResult.Exception(exception));
                    logger.LogWarning(exception, $"Failed to import files for audiobook {audiobook.Id}");
                }

                return results;
            }
            finally
            {
                archiveImportExtractor.DisposeTemporaryDirectories();
            }
        }
    }
}
