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
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Library.Scanning
{
    public partial class UnmatchedScanBackgroundService(
        IUnmatchedScanQueueService queue,
        IUnmatchedScanProcessor processor,
        ILibraryFilesystemReadiness filesystemReadiness,
        ILogger<UnmatchedScanBackgroundService> logger,
        IHubContext<SettingsHub> hubContext,
        IAppMetricsService metrics,
        TimeProvider? clock = null) : BackgroundService
    {
        // How long the expiry timer rests after a failed purge, so a failure that repeats is logged
        // every few seconds, not in a tight loop
        internal static readonly TimeSpan PurgeFailureBackoff = TimeSpan.FromSeconds(5);

        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            logger.LogInformation("UnmatchedScanBackgroundService waiting for library filesystem initialization");
            await filesystemReadiness.WaitUntilReadyAsync(stoppingToken);
            logger.LogInformation("UnmatchedScanBackgroundService started");
            // Beside the jobs, one at a time: every cancel or fail from outside is announced at once, then every
            // job the server drops (replaced, expired), which the expiry timer feeds. Its own token, since
            // the worker can leave for a reason other than the host stopping, and the announcers
            // must then stop with it
            using var announcerStop = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
            var announcing = Task.WhenAll(
                AnnounceStoppedAsync(announcerStop.Token),
                AnnounceChangesAsync(announcerStop.Token),
                PurgeAtExpiryAsync(announcerStop.Token));
            try
            {
                await foreach (var unmatchedScanJob in queue.Reader.ReadAllAsync(stoppingToken))
                {
                    if (unmatchedScanJob.CancellationToken.IsCancellationRequested)
                    {
                        // Canceled while it waited in the queue (its token is only canceled with the
                        // job, under its lock): already announced by AnnounceStoppedAsync, so
                        // skipped without an event
                        metrics.Increment("worker.unmatchedscanbackgroundservice.job.canceled");
                        logger.LogInformation("Skipping canceled unmatched scan job {JobId}", unmatchedScanJob.Id);
                        continue;
                    }

                    try
                    {
                        metrics.Increment("worker.unmatchedscanbackgroundservice.job.started");
                        using var jobCancellation = CancellationTokenSource.CreateLinkedTokenSource(
                            stoppingToken,
                            unmatchedScanJob.CancellationToken);
                        await processor.ProcessJobAsync(unmatchedScanJob, jobCancellation.Token);
                        metrics.Increment("worker.unmatchedscanbackgroundservice.job.completed");
                    }
                    catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                    {
                        metrics.Increment("worker.unmatchedscanbackgroundservice.job.skipped");
                        throw;
                    }
                    catch (OperationCanceledException) when (unmatchedScanJob.CancellationToken.IsCancellationRequested)
                    {
                        // Canceled while it ran: the queue holds the Canceled status, and the announcer
                        // announced it when it was canceled, so no event here
                        metrics.Increment("worker.unmatchedscanbackgroundservice.job.canceled");
                        logger.LogInformation("Unmatched scan job {JobId} stopped after being canceled", unmatchedScanJob.Id);
                    }
                    catch (OperationCanceledException ex)
                    {
                        await HandleJobFailureAsync(unmatchedScanJob, ex, stoppingToken);
                    }
                    catch (Exception ex) when (WorkerExceptionClassifier.IsNonFatal(ex))
                    {
                        await HandleJobFailureAsync(unmatchedScanJob, ex, stoppingToken);
                    }
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                logger.LogInformation("UnmatchedScanBackgroundService stopping due to host shutdown");
            }
            finally
            {
                // On every way out the announcers are stopped, then awaited: a fault of one is observed,
                // never lost, and they can't keep the worker alive once the loop is left
                announcerStop.Cancel();
                try
                {
                    await announcing;
                }
                catch (OperationCanceledException)
                {
                    // Stopped just above: nothing left to announce
                }
            }
        }

        // Decided from the worker's own job (still read when the queue no longer has it), and after
        // the Failed write: a cancel landing before it keeps the job Canceled, and drops the write
        private async Task HandleJobFailureAsync(UnmatchedScanJob unmatchedScanJob, Exception scanException, CancellationToken stoppingToken)
        {
            var unmatchedScanJobId = unmatchedScanJob.Id;
            if (string.Equals(unmatchedScanJob.Snapshot().Status, UnmatchedScanStatus.Completed, StringComparison.Ordinal))
            {
                // The processor commits results before publishing its SignalR notification.
                // A post-completion notification failure must never downgrade a successful scan.
                metrics.Increment("worker.unmatchedscanbackgroundservice.job.completed");
                logger.LogWarning(
                    scanException,
                    "Unmatched scan job {JobId} completed, but a post-completion side effect failed",
                    unmatchedScanJobId);
                return;
            }

            var statusBeforeFailure = unmatchedScanJob.Snapshot().Status;
            if (statusBeforeFailure is not (UnmatchedScanStatus.Failed or UnmatchedScanStatus.Canceled))
            {
                RecordFailure(unmatchedScanJobId, scanException, stoppingToken);
            }
            if (ReportCanceledFailure(unmatchedScanJob, scanException)) return;
            // RecordFailure swallows a failed status update: the job would stay active for good (every
            // later start of its folder would join it), so the queue is made to fail it directly
            if (!string.Equals(unmatchedScanJob.Snapshot().Status, UnmatchedScanStatus.Failed, StringComparison.Ordinal))
                queue.ForceFailed(unmatchedScanJobId, scanException.Message, UnmatchedScanFailure.ReasonOf(scanException));
            // The page is told of a failure only when the job really says Failed (a job the queue
            // no longer holds can't be failed)
            if (!string.Equals(unmatchedScanJob.Snapshot().Status, UnmatchedScanStatus.Failed, StringComparison.Ordinal))
            {
                metrics.Increment("worker.unmatchedscanbackgroundservice.job.failed");
                logger.LogError(
                    scanException,
                    "Unmatched scan job {JobId} failed, but its failed status was not recorded: no failure is announced",
                    unmatchedScanJobId);
                return;
            }

            metrics.Increment("worker.unmatchedscanbackgroundservice.job.failed");
            logger.LogError(scanException, "Unmatched scan job {JobId} failed", unmatchedScanJobId);

            try
            {
                await hubContext.Clients.All.SendAsync(
                    "UnmatchedScanComplete",
                    new
                    {
                        jobExternalId = unmatchedScanJob.JobExternalId,
                        count = 0,
                        error = UnmatchedScanPublicError.FromInternal(scanException.Message),
                        errorReason = UnmatchedScanFailure.ReasonOf(scanException)
                    },
                    stoppingToken);
            }
            catch (OperationCanceledException notificationException) when (
                !stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning(
                    notificationException,
                    "Unmatched scan job {JobId} failed, but its completion notification was canceled internally",
                    unmatchedScanJobId);
            }
            catch (Exception notificationException) when (
                WorkerExceptionClassifier.IsNonFatal(notificationException))
            {
                logger.LogWarning(
                    notificationException,
                    "Unmatched scan job {JobId} failed, but its completion notification could not be published",
                    unmatchedScanJobId);
            }
        }

        internal static List<List<string>> BuildGroupedFilesForFolder(
            IEnumerable<string> files,
            string folderPath,
            FileSystemPathSemantics semantics,
            IReadOnlyDictionary<string, PathParsedMetadata>? embeddedTagsByFile = null) =>
            UnmatchedScanProcessor.BuildGroupedFilesForFolder(
                files,
                folderPath,
                semantics,
                embeddedTagsByFile);
    }

    public partial class UnmatchedScanProcessor
    {
        public async Task ProcessJobAsync(UnmatchedScanJob unmatchedScanJob, CancellationToken cancellationToken)
        {
            _logger.LogInformation("Processing unmatched scan job {JobId} for {Path}", unmatchedScanJob.Id, unmatchedScanJob.RootFolderPath);
            _queue.UpdateJob(unmatchedScanJob.Id, UnmatchedScanStatus.Processing);
            // A job canceled meanwhile keeps its Canceled status: stop here rather than report it
            unmatchedScanJob.CancellationToken.ThrowIfCancellationRequested();

            var outcome = await ScanAsync(unmatchedScanJob.RootFolderPath, cancellationToken);

            _queue.UpdateJob(
                unmatchedScanJob.Id,
                UnmatchedScanStatus.Completed,
                outcome.Results,
                warnings: outcome.Warnings);
            // A cancel that landed before the Completed write made the queue drop it: the job is Canceled,
            // already announced, so no Complete event may follow
            unmatchedScanJob.CancellationToken.ThrowIfCancellationRequested();
            _logger.LogInformation(
                "Unmatched scan job {JobId} completed: {Count} unmatched items, {WarningCount} warning(s)",
                unmatchedScanJob.Id,
                outcome.Results.Count,
                outcome.Warnings.Count);

            await _hubContext.Clients.All.SendAsync(
                "UnmatchedScanComplete",
                new
                {
                    jobExternalId = unmatchedScanJob.JobExternalId,
                    count = outcome.Results.Count,
                    warningCount = outcome.Warnings.Count
                },
                cancellationToken);
        }

        private async Task<UnmatchedScanOutcome> ScanAsync(string rootFolderPath, CancellationToken ct)
        {
            using var scope = _scopeFactory.CreateScope();
            var fileRepository = scope.ServiceProvider.GetRequiredService<IAudiobookFileRepository>();
            var audiobookRepository = scope.ServiceProvider.GetRequiredService<IAudiobookRepository>();
            var configService = scope.ServiceProvider.GetRequiredService<IConfigurationService>();
            var scanAuthorizationService = scope.ServiceProvider
                .GetRequiredService<IScanPathAuthorizationService>();
            var fileSystem = scope.ServiceProvider.GetRequiredService<IFileSystem>();
            var appSettings = await configService.GetApplicationSettingsAsync();
            var concurrency = Math.Clamp(appSettings?.UnmatchedScanConcurrency ?? 2, 1, 8);
            var authorization = await scanAuthorizationService.AuthorizeAsync(
                rootFolderPath,
                ct);
            if (!authorization.IsAuthorized
                || authorization.Path == null
                || !authorization.Identity.HasValue)
            {
                throw new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderInaccessible,
                    authorization.Error
                        ?? "The unmatched scan root could not be authorized safely.");
            }

            var canonicalRootFolderPath = authorization.Path;
            var semantics = authorization.Identity.Value.Semantics;

            // Load all tracked file paths (normalized) from DB.
            // Check BOTH AudiobookFiles (multi-file imports) AND Audiobook.FilePath (single-file imports)
            // so that files already in the library are not reported as unmatched.
            var trackedFromFiles = await fileRepository.GetAllFilePathsAsync(semantics, ct);

            var allAudiobooks = await audiobookRepository.GetAllAsync();
            var trackedFromAudiobooks = allAudiobooks
                .Where(a => a.FilePath != null)
                .Select(a => a.FilePath!)
                .ToList();

            var trackedNormalized = new HashSet<string>(
                trackedFromFiles.Concat(trackedFromAudiobooks)
                    .Select(path => NormalizePath(path, semantics.Syntax)),
                semantics.Comparer);

            // Walk the root folder tree through the same pinned/generation-aware
            // enumeration primitive used by authoritative audiobook scans.
            using var pinnedRoot = PinnedDirectoryCreation.OpenPinnedBoundary(
                canonicalRootFolderPath);
            if (!pinnedRoot.VisiblePathMatches())
            {
                throw new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderChanged,
                    "The unmatched scan root changed after authorization.");
            }
            var enumeration = ScanFileDiscovery.CollectCandidates(
                fileSystem,
                canonicalRootFolderPath,
                jobId: Guid.Empty,
                _logger,
                semantics,
                pinnedRoot,
                requireDurableGenerationProof: false);
            if (enumeration.Issues.Any(issue =>
                    issue.Kind == ScanDiscoveryIssueKind.DirectoryGenerationChanged))
            {
                throw new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderChanged,
                    "The unmatched scan root changed during enumeration.");
            }

            var rootEnumerationFailure = enumeration.Issues.Any(issue =>
                issue.Kind == ScanDiscoveryIssueKind.EnumerationFailure
                && !string.IsNullOrWhiteSpace(issue.Path)
                && FileSystemPathIdentity.AreEquivalent(
                    issue.Path!,
                    canonicalRootFolderPath,
                    semantics));
            if (rootEnumerationFailure)
            {
                throw new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderUnavailable,
                    "The unmatched scan root became unavailable during enumeration.");
            }

            var skippedPathCount = enumeration.Issues.Count(issue =>
                issue.Kind == ScanDiscoveryIssueKind.EnumerationFailure);
            var warnings = new List<string>();
            if (skippedPathCount > 0)
            {
                warnings.Add(
                    skippedPathCount == 1
                        ? "One path could not be read and was skipped. Other readable library-import results were preserved."
                        : $"{skippedPathCount} paths could not be read and were skipped. Other readable library-import results were preserved.");
            }

            // The enumeration can't be interrupted: a scan canceled during it stops here
            ct.ThrowIfCancellationRequested();
            var candidates = enumeration.Candidates.ToList();

            // Filter to untracked files
            var unmatched = candidates
                .Where(f => !trackedNormalized.Contains(NormalizePath(f, semantics.Syntax)))
                .ToList();

            // Two-level grouping:
            // 1. Group by parent directory (folder = one audiobook in the common case).
            // 2. Within each directory that has multiple files, sub-group by a normalized
            //    title stem extracted from the filename. Files that share the same stem
            //    are parts of the same audiobook. Distinct stems remain separate entries,
            //    except for ancillary tracks like "Foreword" or "Introduction", which stay
            //    attached when there is only one primary book group in the folder.
            var folderGroups = unmatched
                .GroupBy(
                    f => Path.GetFullPath(Path.GetDirectoryName(f) ?? canonicalRootFolderPath),
                    semantics.Comparer)
                .ToList();

            // Resolve ffprobe path once for the whole scan (null = not available)
            var ffprobePath =
                OperatingSystem.IsWindows()
                    || OperatingSystem.IsLinux()
                    || OperatingSystem.IsMacOS()
                    ? await _ffmpegService.GetFfprobePathAsync()
                    : null;

            var results = new System.Collections.Concurrent.ConcurrentBag<UnmatchedFileResult>();

            // Parallel.ForEachAsync only allocates active slots and avoids creating all tasks up front.
            await Parallel.ForEachAsync(folderGroups,
                new ParallelOptions { MaxDegreeOfParallelism = concurrency, CancellationToken = ct },
                async (folderGroup, token) =>
                {
                    var bookFolder = folderGroup.Key;
                    var folderFiles = folderGroup.ToList();
                    IReadOnlyDictionary<string, PathParsedMetadata>? embeddedTagsByFile = null;

                    var groupedFiles = BuildGroupedFilesForFolder(folderFiles, bookFolder, semantics);
                    if (!string.IsNullOrEmpty(ffprobePath))
                    {
                        embeddedTagsByFile = await ReadEmbeddedTagsForFilesAsync(
                            folderFiles,
                            ffprobePath,
                            semantics,
                            enumeration.FileObjectIdentities,
                            token);
                        if (groupedFiles.Count > 1)
                        {
                            groupedFiles = BuildGroupedFilesForFolder(
                                folderFiles,
                                bookFolder,
                                semantics,
                                embeddedTagsByFile);
                        }
                    }

                    foreach (var files in groupedFiles)
                    {
                        var plans = MultiFileImportPlanner.BuildPlans(
                            files.Select(f => (FullPath: f, RelativePath: (string?)Path.GetRelativePath(bookFolder, f))),
                            semantics.Comparer);
                        var orderedFiles = plans.Select(p => p.FullPath).ToList();
                        var representative = orderedFiles.First();
                        var parsed = PathMetadataParser.ParsePathOnly(
                            representative,
                            rootFolderPath,
                            semantics);
                        await ApplyPinnedFolderMetadataAsync(
                            parsed,
                            parsed.BookFolderPath ?? string.Empty,
                            enumeration,
                            semantics,
                            token);

                        PathParsedMetadata? tags = null;
                        if (embeddedTagsByFile != null && embeddedTagsByFile.TryGetValue(representative, out var cachedTags))
                        {
                            tags = cachedTags;
                        }
                        else if (!string.IsNullOrEmpty(ffprobePath))
                        {
                            var canonicalRepresentative = FileSystemPathIdentity.Canonicalize(
                                representative,
                                semantics.Syntax);
                            enumeration.FileObjectIdentities.TryGetValue(
                                canonicalRepresentative,
                                out var expectedPhysicalObjectIdentity);
                            if (string.Equals(
                                    expectedPhysicalObjectIdentity,
                                    ScanFileDiscovery.PinnedPathOnlyIdentity,
                                    StringComparison.Ordinal))
                            {
                                expectedPhysicalObjectIdentity = null;
                            }

                            using var lease =
                                PinnedAudiobookFileRegistrationLease.OpenForMetadataRead(
                                    representative,
                                    expectedPhysicalObjectIdentity);
                            tags = await PathMetadataParser.ReadEmbeddedTagsAsync(
                                lease.MetadataPath,
                                ffprobePath,
                                token);
                            if (!lease.MatchesCurrentPublication())
                            {
                                throw new UnmatchedScanFailureException(
                                    UnmatchedScanFailureReason.FolderChanged,
                                    "The unmatched metadata candidate changed during embedded-tag extraction.");
                            }
                        }

                        if (tags != null)
                        {
                            ApplyEmbeddedTags(parsed, tags);
                        }

                        var relativeFolder = bookFolder.Length > rootFolderPath.Length
                            ? bookFolder[(rootFolderPath.Length)..].TrimStart(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                            : bookFolder;

                        var totalSize = files.Sum(file =>
                            enumeration.FileLengths.TryGetValue(file, out var length)
                                ? length
                                : 0L);

                        results.Add(new UnmatchedFileResult
                        {
                            FullPath = representative,
                            SourceFiles = orderedFiles,
                            RelativePath = relativeFolder,
                            BookFolder = bookFolder,
                            Size = totalSize,
                            FileCount = orderedFiles.Count,
                            DurationSeconds = GetCompleteDurationSeconds(orderedFiles, embeddedTagsByFile),
                            Title = parsed.Title,
                            Author = parsed.Author,
                            Series = parsed.Series,
                            SeriesNumber = parsed.SeriesNumber,
                            Year = parsed.Year,
                            Narrator = parsed.Narrator,
                            Narrators = GetKnownNarrators(orderedFiles, embeddedTagsByFile, parsed.Narrator),
                            Description = parsed.Description,
                            CoverPath = parsed.CoverPath,
                            Asin = parsed.Asin,
                            Format = Path.GetExtension(representative).TrimStart('.').ToUpperInvariant()
                        });
                    }
                });

            return new UnmatchedScanOutcome(
                results
                    .OrderBy(r => r.Author)
                    .ThenBy(r => r.Series)
                    .ThenBy(r => r.Title)
                    .ToList(),
                warnings);
        }

    }
}
