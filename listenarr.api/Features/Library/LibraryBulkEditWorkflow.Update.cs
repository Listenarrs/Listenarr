/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using System.Text.Json;
using Listenarr.Application.Common.Exceptions;
using Listenarr.Domain.Common;
using Microsoft.AspNetCore.Mvc;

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

                var plan = await PlanRootDestinationAsync(audiobook, rootPath, settings, scope.ServiceProvider, cancellationToken);
                if (plan.Error != null)
                    return new RootFolderRewriteOutcome(false, null, plan.Error);
                var newBasePath = plan.Destination!;
                if (!_fileSystem.TryValidateMutationTarget(
                        newBasePath,
                        [rootPath],
                        out newBasePath,
                        out var reason))
                {
                    return new RootFolderRewriteOutcome(
                        false,
                        null,
                        $"Computed audiobook path is outside the selected root folder: {reason}");
                }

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

                var destinationRoot = destinationRootOrPath;
                var plan = await PlanRootDestinationAsync(audiobook, destinationRoot, settings, scope.ServiceProvider, cancellationToken);
                if (plan.Error != null)
                    return plan;
                var destination = plan.Destination!;
                if (!_fileSystem.TryValidateMutationTarget(
                        destination,
                        [destinationRoot],
                        out destination,
                        out var reason))
                {
                    return new PhysicalPathChangePlan(
                        null,
                        $"Computed audiobook path is outside the selected destination root: {reason}");
                }

                return new PhysicalPathChangePlan(destination, null);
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
            var candidates = roots.Select(root => (root.Path, root.CaseSensitivityMode)).ToList();
            if (candidates.Count == 0 && !string.IsNullOrWhiteSpace(settings?.OutputPath))
                candidates.Add((settings.OutputPath, FileSystemCaseSensitivityMode.Auto));

            foreach (var candidate in candidates.OrderByDescending(root => root.Path.Length))
            {
                if (!FileSystemPathIdentity.TryDetectAbsoluteSyntax(candidate.Path, out var syntax)
                    || !FileSystemPathIdentity.StoredPathMayTouchBoundary(audiobook.BasePath, candidate.Path,
                        new FileSystemPathSemantics(syntax, FileSystemCaseSensitivity.Insensitive)))
                    continue;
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
            IReadOnlyList<(string Path, FileSystemCaseSensitivityMode CaseSensitivityMode)> roots,
            IFileSystemSemanticsResolver resolver,
            CancellationToken ct)
        {
            if (!FileSystemPathIdentity.TryDetectAbsoluteSyntaxForHost(targetPath, out var syntax))
                return null;

            foreach (var root in roots.OrderByDescending(candidate => candidate.Path.Length))
            {
                if (string.IsNullOrWhiteSpace(root.Path)
                    || !FileSystemPathIdentity.StoredBoundaryMayContainPath(
                        root.Path, targetPath, syntax, root.CaseSensitivityMode))
                    continue;
                if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                        root.Path, out var canonicalRoot, out _))
                    return null;
                var resolution = await resolver.ResolveAsync(canonicalRoot, root.CaseSensitivityMode, ct);
                if (resolution.State != PathIdentityState.Valid)
                    return null;
                if (FileSystemPathIdentity.IsSameOrInside(targetPath, canonicalRoot, resolution.Semantics))
                    return resolution;
            }

            // A caller's later destination authorization still decides whether
            // an unconfigured target is allowed; this does not grant authority.
            return await resolver.ResolveAsync(targetPath, FileSystemCaseSensitivityMode.Auto, ct);
        }

        private static string GetActionResultError(IActionResult result)
        {
            if (result is ObjectResult { Value: not null } objectResult)
            {
                try
                {
                    var element = JsonSerializer.SerializeToElement(objectResult.Value);
                    if (element.ValueKind == JsonValueKind.Object
                        && element.TryGetProperty("message", out var message)
                        && !string.IsNullOrWhiteSpace(message.GetString()))
                    {
                        return message.GetString()!;
                    }
                }
                catch (Exception exception) when (exception is JsonException or NotSupportedException)
                {
                    // Fall back to the status-based message below.
                }

                return $"Physical move enqueue failed with status {objectResult.StatusCode ?? 500}.";
            }

            return "Physical move enqueue failed.";
        }

        private async Task<BulkUpdateOutcome> UpdateOneAsync(
            int id,
            Dictionary<string, object>? updates,
            bool rootFolderRewritten,
            bool physicalPathChangeRequested,
            CancellationToken cancellationToken)
        {
            var errors = new List<string>();
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                using var scope = _scopeFactory.CreateScope();
                var repository = scope.ServiceProvider.GetRequiredService<IAudiobookRepository>();
                var audiobook = await repository.GetByIdAsync(id);
                cancellationToken.ThrowIfCancellationRequested();
                if (audiobook == null)
                {
                    errors.Add($"Audiobook with ID {id} not found");
                    return new BulkUpdateOutcome(false, false, errors);
                }

                var changed = false;
                var historyMessages = new List<string>();
                if (updates != null && updates.TryGetValue("monitored", out var monitoredObj))
                {
                    try
                    {
                        var monitored = ParseBooleanUpdate(monitoredObj);
                        audiobook.Monitored = monitored;
                        changed = true;
                        _logger.LogInformation("Set Monitored={Monitored} for audiobook id={Id}", monitored, id);
                        historyMessages.Add($"Monitored set to {monitored}");
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException
                        && ex is not OutOfMemoryException
                        && ex is not StackOverflowException)
                    {
                        _logger.LogDebug(
                            ex,
                            "Rejected invalid monitored value for audiobook {AudiobookId}",
                            id);
                        errors.Add("Invalid monitored value");
                    }
                }

                if (updates != null && updates.TryGetValue("qualityProfileId", out var qualityProfileObj))
                {
                    try
                    {
                        var qualityProfileId = qualityProfileObj is JsonElement element
                            ? element.GetInt32()
                            : Convert.ToInt32(qualityProfileObj);
                        qualityProfileId = await LibraryQualityProfileSelection.ResolveAsync(
                            scope.ServiceProvider.GetRequiredService<IQualityProfileService>(),
                            qualityProfileId);
                        audiobook.QualityProfileId = qualityProfileId;
                        changed = true;
                        _logger.LogInformation(
                            "Set QualityProfileId={Profile} for audiobook id={Id}",
                            qualityProfileId,
                            id);
                        historyMessages.Add(
                            $"Quality profile set to {qualityProfileId}");
                    }
                    catch (ListenarrApplicationException ex)
                    {
                        errors.Add(ex.SafeDetail);
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException
                        && ex is not OutOfMemoryException
                        && ex is not StackOverflowException)
                    {
                        _logger.LogDebug(
                            ex,
                            "Rejected invalid quality profile value for audiobook {AudiobookId}",
                            id);
                        errors.Add("Invalid qualityProfileId value");
                    }
                }

                if (!changed && !rootFolderRewritten && !physicalPathChangeRequested)
                {
                    errors.Add("No valid updates provided for this audiobook");
                    return new BulkUpdateOutcome(false, false, errors);
                }

                if (changed)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!await repository.UpdateAsync(audiobook))
                    {
                        errors.Add(
                            "The audiobook disappeared before its metadata update could be committed");
                        return new BulkUpdateOutcome(false, false, errors);
                    }

                    foreach (var historyMessage in historyMessages)
                    {
                        await TryAddBulkUpdateHistoryAsync(
                            audiobook,
                            historyMessage);
                    }
                }

                return new BulkUpdateOutcome(errors.Count == 0, changed, errors);
            }
            catch (Exception ex) when (ex is not OperationCanceledException
                && ex is not OutOfMemoryException
                && ex is not StackOverflowException)
            {
                _logger.LogError(
                    ex,
                    "Unhandled bulk update error for audiobook {AudiobookId}",
                    id);
                errors.Add("Unhandled bulk update error");
                return new BulkUpdateOutcome(false, false, errors);
            }
        }

        private sealed record RootFolderRewriteOutcome(
            bool Rewritten,
            string? Destination,
            string? Error);
        private sealed record PhysicalPathChangePlan(string? Destination, string? Error)
        {
            public static PhysicalPathChangePlan NotRequested { get; } = new(null, null);
        }

        private sealed record PhysicalBulkUpdateOutcome(
            PhysicalPathChangePlan Plan,
            BulkUpdateOutcome Update,
            IActionResult? EnqueueResult);

        private sealed record BulkUpdateOutcome(
            bool Success,
            bool MetadataUpdated,
            List<string> Errors);

        private Task<PhysicalBulkUpdateOutcome> ExecutePhysicalPathChangeAsync(
            int id,
            Dictionary<string, object> metadataUpdates,
            ApplicationSettings? settings,
            LibraryController.BulkPathChangeRequest? pathChange,
            CancellationToken cancellationToken) =>
            _filesystemMutationCoordinator.ExecuteExclusiveAsync(
                globalToken => _audiobookOperationCoordinator.ExecuteExclusiveAsync(
                    id,
                    async token =>
                    {
                        await _moveQueueService.EnsureFilesystemMutationAllowedAsync(
                            id,
                            token);
                        var plan = await PlanPhysicalPathChangeAsync(
                            id,
                            pathChange?.DestinationRootOrPath,
                            settings,
                            token);
                        var update = await UpdateOneAsync(
                            id,
                            metadataUpdates,
                            rootFolderRewritten: false,
                            physicalPathChangeRequested: true,
                            token);
                        IActionResult? enqueueResult = null;
                        if (plan.Error == null
                            && !string.IsNullOrWhiteSpace(plan.Destination)
                            && update.Success)
                        {
                            var enqueueToken = update.MetadataUpdated
                                ? CancellationToken.None
                                : token;
                            enqueueToken.ThrowIfCancellationRequested();
                            enqueueResult = await _moveWorkflow.EnqueueAsync(
                                id,
                                new LibraryController.MoveRequest
                                {
                                    DestinationPath = plan.Destination,
                                    MoveFiles = true,
                                    DeleteEmptySource = pathChange?.DeleteEmptySource ?? true
                                },
                                enqueueToken);
                        }

                        return new PhysicalBulkUpdateOutcome(
                            plan,
                            update,
                            enqueueResult);
                    },
                    globalToken),
                cancellationToken);

        private async Task<ApplicationSettings?> TryLoadApplicationSettingsAsync(
            CancellationToken cancellationToken)
        {
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                using var scope = _scopeFactory.CreateScope();
                var configService = scope.ServiceProvider.GetRequiredService<IConfigurationService>();
                var settings = await configService.GetApplicationSettingsAsync();
                cancellationToken.ThrowIfCancellationRequested();
                return settings;
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning(ex, "Failed to load application settings while performing bulk update");
                return null;
            }
        }

        private static bool ParseBooleanUpdate(object? value)
        {
            return value switch
            {
                bool boolean => boolean,
                JsonElement { ValueKind: JsonValueKind.True } => true,
                JsonElement { ValueKind: JsonValueKind.False } => false,
                _ => throw new FormatException(
                    "The update value must be a JSON boolean.")
            };
        }

        private static string? ExtractRootPath(object rootObj)
        {
            if (rootObj is JsonElement jr)
            {
                return jr.ValueKind == JsonValueKind.String ? jr.GetString() : null;
            }

            return rootObj.ToString();
        }

        private async Task TryAddBulkUpdateHistoryAsync(
            Audiobook audiobook,
            string message)
        {
            try
            {
                await _historyRepository.AddAsync(new History
                {
                    AudiobookId = audiobook.Id,
                    AudiobookTitle = audiobook.Title ?? "Unknown",
                    EventType = "Updated",
                    Message = message,
                    Source = "BulkUpdate",
                    Timestamp = DateTime.UtcNow
                });
            }
            catch (Exception exception) when (exception is not (
                OutOfMemoryException or StackOverflowException))
            {
                _logger.LogWarning(
                    exception,
                    "Audiobook {AudiobookId} was updated, but its bulk-update history event could not be recorded",
                    audiobook.Id);
            }
        }

    }
}
