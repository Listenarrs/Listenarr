using Listenarr.Domain.Common;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Library.Scanning;

internal sealed partial class AudiobookScanService(
    IAudiobookRepository audiobookRepository,
    IAudiobookFileRepository fileRepository,
    IAudiobookFileService fileService,
    IHistoryRepository historyRepository,
    IMetadataService metadataService,
    IFileSystem fileSystem,
    IFileSystemSemanticsResolver semanticsResolver,
    IScanPathAuthorizationService pathAuthorizationService,
    IServiceScopeFactory scopeFactory,
    ILogger<AudiobookScanService> logger)
    : IAudiobookScanService
{
    public async Task<AudiobookScanResult> ScanAsync(
        AudiobookScanCommand command,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(command);
        cancellationToken.ThrowIfCancellationRequested();
        if (string.IsNullOrWhiteSpace(command.CorrelationId))
        {
            command = command with
            {
                CorrelationId = $"scan:{command.AudiobookId}:{Guid.NewGuid():N}"
            };
        }

        var semantics = await ValidateCommandAsync(command, cancellationToken);
        using var pinnedAuthority = OpenPinnedScanAuthority(command);
        // Keep discovery's view detached from EF's transactional claim state:
        // a rolled-back insert must not mutate the scan's working placement.
        var audiobook = await audiobookRepository.GetForScanSnapshotAsync(
            command.AudiobookId,
            cancellationToken)
            ?? throw new InvalidOperationException(
                $"Audiobook {command.AudiobookId} no longer exists.");
        var existingFiles = await fileRepository.GetByAudiobookIdAsync(
            audiobook.Id,
            cancellationToken);
        var diagnostics = new List<AudiobookScanDiagnostic>();
        var resolvedExistingPaths = ResolveExistingPaths(
            audiobook,
            existingFiles,
            semantics,
            diagnostics);
        var ownershipMap = await BuildOwnershipMapAsync(
            semantics,
            diagnostics,
            cancellationToken);

        // Keep only the authorized hierarchy pinned across discovery. Individual
        // files and descendant directories close after inspection and reopen when
        // needed; a scan-wide handle per entry would exhaust large libraries.
        var discovery = ScanFileDiscovery.Discover(
            fileSystem,
            command.ScanRoot,
            audiobook,
            Guid.NewGuid(),
            logger,
            semantics,
            resolvedExistingPaths.Values,
            ownershipMap,
            pinnedAuthority.Root,
            requireDurableGenerationProof: false);
        discovery = await EnrichWithMetadataAsync(
            command,
            pinnedAuthority,
            discovery,
            audiobook,
            command.ScanRoot,
            semantics,
            resolvedExistingPaths.Values,
            diagnostics,
            cancellationToken);
        diagnostics.AddRange(discovery.Issues.Select(ToDiagnostic));

        // Discovery can take long enough for an external mount, link, or root
        // identity to change. Re-prove the authorized root before any durable
        // mutation is attempted.
        await ValidateCommandAsync(command, cancellationToken);
        ValidateDiscoverySnapshot(command, pinnedAuthority, discovery);

        if (command.TrackedFilesOnly)
        {
            // Upgrade publication already registered the complete release. Ambient
            // audio in a shared folder must not become part of the next replacement.
            var owned = resolvedExistingPaths.Values.ToHashSet(semantics.Comparer);
            discovery = discovery with { AttributedFiles = discovery.AttributedFiles.Where(owned.Contains).ToArray() };
        }
        var previousBasePath = audiobook.BasePath;
        var plannedBasePath = PlanInitialBasePath(
            command,
            audiobook,
            discovery,
            existingFiles.Count,
            resolvedExistingPaths.Values,
            semantics,
            diagnostics);
        var trackedPaths = resolvedExistingPaths.Values.ToHashSet(
            semantics.Comparer);
        var attributedPaths = discovery.AttributedFiles.ToHashSet(
            semantics.Comparer);
        var initializePlacement = !PathsEquivalent(previousBasePath, plannedBasePath, semantics);
        if (initializePlacement && trackedPaths.Any(attributedPaths.Contains))
        {
            // Existing attributed ownership is already durable. No new
            // claim is required to justify initialization from that evidence.
            if (!await audiobookRepository.TryUpdateBasePathAsync(
                    audiobook.Id, previousBasePath, plannedBasePath, cancellationToken))
                throw new InvalidOperationException(
                    "The audiobook placement changed while the scan was planning its initial directory.");
            audiobook.BasePath = plannedBasePath;
        }
        var createdCount = await ClaimAttributedFilesAsync(
            command, pinnedAuthority, audiobook, discovery,
            discovery.AttributedFiles.Where(path => !trackedPaths.Contains(path)).ToList(),
            command.Source, initializePlacement ? plannedBasePath : null, cancellationToken);
        if (initializePlacement && string.IsNullOrWhiteSpace(audiobook.BasePath))
        {
            var persisted = await audiobookRepository.GetForScanSnapshotAsync(audiobook.Id, cancellationToken);
            audiobook.BasePath = persisted?.BasePath;
            if (string.IsNullOrWhiteSpace(audiobook.BasePath))
                diagnostics.Add(new AudiobookScanDiagnostic(
                    "InitialPlacementNotCommitted", previousBasePath,
                    "No attributed file ownership claim succeeded; placement was not initialized."));
        }

        await ValidateCommandAsync(command, cancellationToken);
        ValidateDiscoverySnapshot(command, pinnedAuthority, discovery);
        var removedFiles = await ReconcileMissingFilesAsync(
            command,
            pinnedAuthority,
            audiobook,
            existingFiles,
            resolvedExistingPaths,
            discovery,
            semantics,
            diagnostics,
            cancellationToken);
        createdCount += await ReconcileLegacyFilePathAsync(
            command,
            pinnedAuthority,
            audiobook,
            discovery,
            semantics,
            diagnostics,
            cancellationToken);

        var refreshed = await audiobookRepository.GetForScanSnapshotAsync(
            audiobook.Id,
            cancellationToken)
            ?? throw new InvalidOperationException(
                $"Audiobook {audiobook.Id} disappeared before scan completion.");
        return new AudiobookScanResult(
            refreshed,
            discovery.AttributedFiles,
            createdCount,
            removedFiles,
            refreshed.BasePath,
            discovery.IsComplete,
            command.AllowReconciliation
                && command.IsAuthoritativeScope
                && discovery.CanReconcile,
            diagnostics);
    }

    private async Task<FileSystemPathSemantics> ValidateCommandAsync(
        AudiobookScanCommand command,
        CancellationToken cancellationToken)
    {
        command.ScanIdentity.ValidateForPath(command.ScanRoot);
        var currentAuthorization = await pathAuthorizationService.AuthorizeAsync(
            command.ScanRoot,
            cancellationToken);
        if (!currentAuthorization.IsAuthorized
            || !currentAuthorization.Identity.HasValue)
        {
            throw new InvalidOperationException(
                currentAuthorization.Error
                    ?? "The scan path is no longer authorized.");
        }

        if (!HasSameAuthority(
                command.ScanIdentity,
                currentAuthorization.Identity.Value))
        {
            throw new InvalidOperationException(
                "The configured scan-root authority changed after authorization.");
        }

        // Persisted scan-path physical identity is legacy diagnostic
        // information only. Current path semantics plus the live pinned hierarchy
        // authorize this scan operation.
        if (!fileSystem.DirectoryExists(command.ScanRoot))
        {
            throw new DirectoryNotFoundException(
                "The authoritative scan root no longer exists.");
        }

        if (fileSystem.IsReparsePoint(command.ScanRoot))
        {
            throw new InvalidOperationException(
                "The authoritative scan root became a symbolic link or reparse point.");
        }

        if (command.ScanIdentity.RequestedMode == FileSystemCaseSensitivityMode.Auto)
        {
            var current = await semanticsResolver.ResolveAsync(
                command.ScanIdentity.BoundaryPath,
                FileSystemCaseSensitivityMode.Auto,
                cancellationToken);
            if (current.State != PathIdentityState.Valid
                || current.Semantics != command.ScanIdentity.Semantics)
            {
                throw new InvalidOperationException(
                    "The scan filesystem identity changed after authorization.");
            }
        }

        return command.ScanIdentity.Semantics;
    }

    private static bool HasSameAuthority(
        PathIdentitySnapshot persisted,
        PathIdentitySnapshot current) =>
        persisted.Syntax == current.Syntax
        && persisted.CaseSensitivity == current.CaseSensitivity
        && persisted.RequestedMode == current.RequestedMode
        && FileSystemPathIdentity.AreEquivalent(
            persisted.BoundaryPath,
            current.BoundaryPath,
            current.Semantics);

    private async Task<int> ClaimAttributedFilesAsync(
        AudiobookScanCommand command,
        PinnedScanAuthority pinnedAuthority,
        Audiobook audiobook,
        ScanDiscoveryResult discovery,
        IReadOnlyCollection<string> attributedFiles,
        string source,
        string? plannedInitialBasePath,
        CancellationToken cancellationToken)
    {
        var created = 0;
        foreach (var filePath in attributedFiles)
        {
            cancellationToken.ThrowIfCancellationRequested();
            await ValidateCommandAsync(command, cancellationToken);
            try
            {
                ValidateDiscoveredPathParent(
                    command,
                    pinnedAuthority,
                    discovery,
                    filePath);
                using var registrationLease = OpenPinnedMetadataFile(
                    command,
                    pinnedAuthority,
                    discovery,
                    filePath);
                bool createdFile;
                if (plannedInitialBasePath != null && string.IsNullOrWhiteSpace(audiobook.BasePath))
                {
                    // An aborted EF transaction can leave its context unable to
                    // accept another claim. Keep each initial claim independent
                    // of the scan and of later candidates.
                    using var claimScope = scopeFactory.CreateScope();
                    createdFile = await claimScope.ServiceProvider.GetRequiredService<IAudiobookFileService>()
                        .ClaimScannedFileWithInitialPlacementAsync(
                            audiobook, registrationLease, plannedInitialBasePath, source, cancellationToken);
                }
                else
                {
                    createdFile = await fileService.EnsureAudiobookFileAsync(
                        audiobook, registrationLease, source, cancellationToken);
                }

                if (createdFile)
                {
                    created++;
                }
            }
            catch (Exception exception) when (WorkerExceptionClassifier.IsNonFatal(exception))
            {
                logger.LogWarning(
                    exception,
                    "Failed to claim attributed audiobook file {Path} for audiobook {AudiobookId}",
                    LogRedaction.SanitizeFilePath(filePath),
                    audiobook.Id);
            }
        }

        return created;
    }

    private static bool PathsEquivalent(
        string? left,
        string? right,
        FileSystemPathSemantics semantics)
    {
        if (string.IsNullOrWhiteSpace(left)
            || string.IsNullOrWhiteSpace(right))
        {
            return string.IsNullOrWhiteSpace(left)
                && string.IsNullOrWhiteSpace(right);
        }

        return FileSystemPathIdentity.AreEquivalent(left, right, semantics);
    }

    private static AudiobookScanDiagnostic ToDiagnostic(ScanDiscoveryIssue issue) =>
        new(
            issue.Kind.ToString(),
            issue.Path,
            issue.Message);
}
