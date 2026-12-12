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
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Api.Features.Library
{
    public sealed partial class LibraryBulkEditWorkflow
    {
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
