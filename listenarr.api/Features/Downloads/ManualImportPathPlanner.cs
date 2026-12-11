/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using Listenarr.Api.Dtos.ManualImport;
using Listenarr.Application.Common;
using Listenarr.Domain.Common;

namespace Listenarr.Api.Features.Downloads;

public sealed record ManualImportPathPlan(
    string DestinationPath,
    string AudiobookBasePath);

public sealed class ManualImportPathPlanner
{
    private readonly IFileNamingService _fileNamingService;

    public ManualImportPathPlanner(IFileNamingService fileNamingService)
    {
        _fileNamingService = fileNamingService;
    }

    public static string? DetermineScanPath(IReadOnlyList<string> destinationPaths)
    {
        return FileUtils.GetCommonDirectory(destinationPaths);
    }

    public async Task<ManualImportPathPlan> GeneratePathAsync(
        Audiobook audiobook,
        AudioMetadata metadata,
        ManualImportItemDto item,
        string destinationBasePath,
        List<RootFolder> rootFolders,
        ApplicationSettings settings,
        FileSystemPathSemantics destinationSemantics,
        bool isMultiFile = false)
    {
        await Task.CompletedTask;

        var sourceFilePath = item.FullPath ?? string.Empty;

        var basePath = string.IsNullOrWhiteSpace(destinationBasePath)
            ? string.Empty
            : FileUtils.NormalizeStoredPath(destinationBasePath);
        var configuredOutput = settings.OutputPath ?? string.Empty;
        var isCustomBasePath = IsCustomBasePath(basePath, configuredOutput, rootFolders, destinationSemantics);
        // A stored root is a valid flat placement, even before the first file.
        // There is no evidence distinguishing an old root placeholder from an
        // intentionally flat book. Only missing placement may be initialized.
        if (!isCustomBasePath && !string.IsNullOrWhiteSpace(audiobook.BasePath)
            && FileSystemPathIdentity.AreEquivalent(audiobook.BasePath, basePath, destinationSemantics))
            isCustomBasePath = true;

        var extension = Path.GetExtension(sourceFilePath).ToLowerInvariant();
        if (string.IsNullOrEmpty(extension))
        {
            extension = ".m4b";
        }

        var variables = BuildNamingVariables(audiobook, metadata, item, isMultiFile, out var stableSuffixNumber);

        var folderRelative = isCustomBasePath ? string.Empty
            : AudiobookDestinationPlanner.Render(audiobook, settings, _fileNamingService, isMultiFile);
        var fileRelative = AudiobookDestinationPlanner.RenderFile(
            settings, _fileNamingService, variables, extension, isMultiFile, stableSuffixNumber);
        var audiobookBasePath = string.IsNullOrWhiteSpace(basePath) || string.IsNullOrWhiteSpace(folderRelative)
            ? basePath : CombineWithOptionalBase(basePath, folderRelative);
        var destinationPath = CombineWithOptionalBase(
            string.IsNullOrWhiteSpace(folderRelative) ? basePath
                : CombineWithOptionalBase(basePath, folderRelative), fileRelative);
        return new ManualImportPathPlan(destinationPath, audiobookBasePath);
    }

    public static string CombineWithOptionalBase(string? basePath, string candidatePath)
    {
        return FileUtils.CombineWithOptionalBase(basePath, candidatePath);
    }

    public static List<ManualImportItemDto> BuildOrderedItems(
        IEnumerable<ManualImportItemDto> items,
        StringComparer sourcePathComparer)
    {
        var ordered = new List<ManualImportItemDto>();

        foreach (var validItems in items.GroupBy(i => i.MatchedAudiobookId).Select(g => g.Where(i => !string.IsNullOrWhiteSpace(i.FullPath)).ToList()))
        {
            if (validItems.Count == 0)
            {
                continue;
            }

            var plans = MultiFileImportPlanner.BuildPlans(
                validItems.Select(i => (i.FullPath!, string.IsNullOrWhiteSpace(i.RelativePath) ? null : i.RelativePath)),
                sourcePathComparer);
            var itemLookup = validItems.ToDictionary(i => i.FullPath!, sourcePathComparer);
            var diskNumbersForNaming = MultiFileImportPlanner.BuildStableNamingNumbers(plans, p => p.DiskNumberHint, sourcePathComparer);
            var chapterNumbersForNaming = MultiFileImportPlanner.BuildStableNamingNumbers(plans, p => p.ChapterNumberHint, sourcePathComparer);

            ordered.AddRange(plans
                .Select(plan =>
                {
                    if (!itemLookup.TryGetValue(plan.FullPath, out var item))
                    {
                        return null;
                    }

                    item.SequenceNumberHint = plan.SequenceNumber;
                    item.DiskNumberHint = diskNumbersForNaming.TryGetValue(plan.FullPath, out var diskNumber) ? diskNumber : plan.DiskNumberHint;
                    item.ChapterNumberHint = chapterNumbersForNaming.TryGetValue(plan.FullPath, out var chapterNumber) ? chapterNumber : plan.ChapterNumberHint;
                    return item;
                })
                .Where(item => item != null)!
                .Cast<ManualImportItemDto>());
        }

        foreach (var invalidItem in items.Where(i => string.IsNullOrWhiteSpace(i.FullPath)))
        {
            ordered.Add(invalidItem);
        }

        return ordered;
    }

    private static bool IsCustomBasePath(
        string basePath,
        string configuredOutput,
        List<RootFolder> rootFolders,
        FileSystemPathSemantics destinationSemantics)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(basePath))
            {
                return false;
            }

            if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    basePath,
                    out var baseFull,
                    out _))
            {
                return true;
            }

            var configuredFull = string.Empty;
            var hasConfiguredOutput = rootFolders.Count == 0 && !string.IsNullOrWhiteSpace(configuredOutput)
                && FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    configuredOutput,
                    out configuredFull,
                    out _);
            var isCustomBasePath = !hasConfiguredOutput
                || !FileSystemPathIdentity.AreEquivalent(
                    baseFull,
                    configuredFull,
                    destinationSemantics);

            if (isCustomBasePath)
            {
                var isRootFolder = rootFolders.Any(root =>
                    FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                        root.Path,
                        out var rootPath,
                        out _)
                    && FileSystemPathIdentity.AreEquivalent(
                        rootPath,
                        baseFull,
                        destinationSemantics));
                if (isRootFolder) isCustomBasePath = false;
            }

            return isCustomBasePath;
        }
        catch (Exception caughtEx) when (caughtEx is not OperationCanceledException && caughtEx is not OutOfMemoryException && caughtEx is not StackOverflowException)
        {
            // When identity comparison cannot be completed, avoid falling back to host rules.
            return !string.IsNullOrWhiteSpace(basePath);
        }
    }

    private static Dictionary<string, object> BuildNamingVariables(
        Audiobook audiobook,
        AudioMetadata metadata,
        ManualImportItemDto item,
        bool isMultiFile,
        out int? stableSuffixNumber)
    {
        var effectiveDiskNumber = item.DiskNumberHint
            ?? (metadata.DiscNumber is > 0 ? metadata.DiscNumber : null);
        var effectiveChapterNumber = item.ChapterNumberHint
            ?? (metadata.TrackNumber is > 0 ? metadata.TrackNumber : null);

        if (isMultiFile)
        {
            effectiveDiskNumber ??= effectiveChapterNumber;
            effectiveChapterNumber ??= effectiveDiskNumber;
        }

        stableSuffixNumber = effectiveChapterNumber ?? effectiveDiskNumber ?? item.SequenceNumberHint;
        return AudiobookNamingTokens.ForBook(audiobook, metadata, effectiveDiskNumber, effectiveChapterNumber);
    }

}
