using Listenarr.Application.Common.Exceptions;
using Listenarr.Domain.Common;

namespace Listenarr.Api.Features.Library
{
    public sealed partial class LibraryBulkEditWorkflow
    {
        private async Task<RootFolderRewriteOutcome> RewriteRootFolderIfRequestedAsync(
            int id,
            Dictionary<string, object>? updates,
            ApplicationSettings? settings,
            string? explicitRootPath = null,
            CancellationToken cancellationToken = default)
        {
            object? rootObject = explicitRootPath;
            if (rootObject == null
                && (updates == null || !updates.TryGetValue("rootFolder", out rootObject)))
            {
                return new RootFolderRewriteOutcome(false, null, null);
            }

            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                var rootPath = ExtractRootPath(rootObject);
                if (string.IsNullOrWhiteSpace(rootPath))
                {
                    return new RootFolderRewriteOutcome(false, null, "Invalid rootFolder value");
                }

                using var scope = _scopeFactory.CreateScope();
                var repository = scope.ServiceProvider.GetRequiredService<IAudiobookRepository>();
                var audiobook = await repository.GetByIdAsync(id);
                cancellationToken.ThrowIfCancellationRequested();
                if (audiobook == null)
                {
                    return new RootFolderRewriteOutcome(
                        false,
                        null,
                        $"Audiobook with ID {id} not found");
                }

                var plan = await PlanValidatedRootDestinationAsync(audiobook, rootPath, settings,
                    scope.ServiceProvider, "root folder", cancellationToken);
                if (plan.Error != null)
                    return new RootFolderRewriteOutcome(false, null, plan.Error);
                var newBasePath = plan.Destination!;

                await _destinationRewriteService.RewriteDestinationAsync(
                    id,
                    newBasePath,
                    audiobook.BasePath,
                    cancellationToken);
                await TryAddBulkUpdateHistoryAsync(
                    audiobook,
                    $"Destination path rewritten to {newBasePath} via bulk update");
                return new RootFolderRewriteOutcome(true, newBasePath, null);
            }
            catch (ListenarrApplicationException ex)
            {
                return new RootFolderRewriteOutcome(false, null, ex.SafeDetail);
            }
            catch (Exception ex) when (ex is not OperationCanceledException
                && ex is not OutOfMemoryException
                && ex is not StackOverflowException)
            {
                _logger.LogError(
                    ex,
                    "Failed to apply root folder for audiobook {AudiobookId}",
                    id);
                return new RootFolderRewriteOutcome(
                    false,
                    null,
                    $"Failed to apply root folder for audiobook {id}");
            }
        }

        private async Task<PhysicalPathChangePlan> PlanPhysicalPathChangeAsync(
            int id,
            string? destinationRootOrPath,
            ApplicationSettings? settings,
            CancellationToken cancellationToken)
        {
            if (string.IsNullOrWhiteSpace(destinationRootOrPath))
            {
                return new PhysicalPathChangePlan(
                    null,
                    "A destination root is required for a physical path change.");
            }

            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                using var scope = _scopeFactory.CreateScope();
                var repository = scope.ServiceProvider.GetRequiredService<IAudiobookRepository>();
                var audiobook = await repository.GetByIdAsync(id);
                cancellationToken.ThrowIfCancellationRequested();
                if (audiobook == null)
                {
                    return new PhysicalPathChangePlan(
                        null,
                        $"Audiobook with ID {id} not found");
                }

                return await PlanValidatedRootDestinationAsync(audiobook, destinationRootOrPath, settings,
                    scope.ServiceProvider, "destination root", cancellationToken);
            }
            catch (ListenarrApplicationException ex)
            {
                return new PhysicalPathChangePlan(null, ex.SafeDetail);
            }
            catch (Exception ex) when (ex is not OperationCanceledException
                && ex is not OutOfMemoryException
                && ex is not StackOverflowException)
            {
                _logger.LogError(
                    ex,
                    "Failed to plan physical move for audiobook {AudiobookId}",
                    id);
                return new PhysicalPathChangePlan(
                    null,
                    $"Failed to plan physical move for audiobook {id}");
            }
        }

        private async Task<PhysicalPathChangePlan> PlanValidatedRootDestinationAsync(
            Audiobook audiobook, string root, ApplicationSettings? settings,
            IServiceProvider services, string rootDescription, CancellationToken ct)
        {
            var plan = await PlanRootDestinationAsync(audiobook, root, settings, services, ct);
            if (plan.Error != null)
                return plan;
            if (!_fileSystem.TryValidateMutationTarget(plan.Destination!, [root],
                    out var destination, out var reason))
                return new PhysicalPathChangePlan(null,
                    $"Computed audiobook path is outside the selected {rootDescription}: {reason}");
            return new PhysicalPathChangePlan(destination, null);
        }

        private async Task<PhysicalPathChangePlan> PlanRootDestinationAsync(
            Audiobook audiobook, string targetRoot, ApplicationSettings? settings,
            IServiceProvider services, CancellationToken ct)
        {
            if (string.IsNullOrWhiteSpace(audiobook.BasePath))
                return new PhysicalPathChangePlan(Path.Join(targetRoot,
                    Listenarr.Application.Common.AudiobookDestinationPlanner.Render(
                        audiobook, settings ?? new ApplicationSettings(), _fileNamingService)), null);

            if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    audiobook.BasePath, out var canonicalBasePath, out _))
                return new PhysicalPathChangePlan(null, "The stored audiobook directory is invalid or ambiguous. Repair placement before changing its root.");

            var roots = await services.GetRequiredService<IRootFolderService>().GetAllAsync();
            var resolver = services.GetRequiredService<IFileSystemSemanticsResolver>();
            var candidates = roots.ToList();
            if (candidates.Count == 0 && !string.IsNullOrWhiteSpace(settings?.OutputPath))
                candidates.Add(new RootFolder { Path = settings.OutputPath, CaseSensitivityMode = FileSystemCaseSensitivityMode.Auto });

            foreach (var candidate in candidates
                .Where(root => FileSystemPathIdentity.TryDetectAbsoluteSyntax(root.Path, out var syntax)
                    && FileSystemPathIdentity.StoredPathMayTouchBoundary(audiobook.BasePath, root.Path,
                        new FileSystemPathSemantics(syntax, FileSystemCaseSensitivity.Insensitive)))
                .OrderByDescending(root => root.Path.Length))
            {
                var source = await resolver.ResolveAsync(candidate.Path, candidate.CaseSensitivityMode, ct);
                if (source.State != PathIdentityState.Valid)
                    return new PhysicalPathChangePlan(null, "Source root filesystem identity is unavailable.");
                if (!FileSystemPathIdentity.TryGetRelativePathWithinBase(
                        candidate.Path, canonicalBasePath, source.Semantics, out var relative))
                    continue;
                var target = await ResolveBulkTargetSemanticsAsync(targetRoot, candidates, resolver, ct);
                if (target == null || target.State != PathIdentityState.Valid)
                    return new PhysicalPathChangePlan(null, "Target root filesystem identity is unavailable.");
                // Flat books have an empty relative coordinate, not a missing
                // placement. The physical move manifest still owns only the
                // tracked files; metadata-only rewrites use the same coordinate.
                if (relative.Length == 0)
                    return new PhysicalPathChangePlan(targetRoot, null);
                if (!FileSystemPathIdentity.TryResolveRelativePathWithinBase(targetRoot,
                        FileSystemPathIdentity.ConvertRelativePathSyntax(relative, source.Semantics.Syntax, target.Semantics.Syntax),
                        target.Semantics, out var destination))
                    return new PhysicalPathChangePlan(null, "The existing relative audiobook path is invalid for the target root.");
                return new PhysicalPathChangePlan(destination, null);
            }

            return new PhysicalPathChangePlan(null, "The audiobook base path is not inside a configured library root.");
        }

        private static async Task<FileSystemSemanticsResolution?> ResolveBulkTargetSemanticsAsync(
            string targetPath,
            IReadOnlyList<RootFolder> roots,
            IFileSystemSemanticsResolver resolver,
            CancellationToken ct)
        {
            var result = await Listenarr.Application.Common.LibraryRootBoundaryResolver.ResolveAsync(
                targetPath, roots, resolver, ct);
            if (result.State == Listenarr.Application.Common.LibraryRootBoundaryResolver.MatchState.Matched)
                return result.Resolution;
            if (result.State != Listenarr.Application.Common.LibraryRootBoundaryResolver.MatchState.Unmatched)
                return null;

            // A caller's later destination authorization still decides whether
            // an unconfigured target is allowed; this does not grant authority.
            return await resolver.ResolveAsync(targetPath, FileSystemCaseSensitivityMode.Auto, ct);
        }

    }
}
