using System.Text.RegularExpressions;
using Listenarr.Domain.Common;
namespace Listenarr.Application.Common;

public static class AudiobookDestinationPlanner
{
    public sealed record Plan(string? BasePath, string? SelectedRoot, string? ErrorCode = null, string? ErrorMessage = null, string? RejectedPath = null);

    public static async Task<Plan> ResolveAsync(
        Audiobook audiobook, string? destinationPath, string? destinationRoot,
        IRootFolderService roots, IConfigurationService configuration, IFileSystem fileSystem,
        IFileNamingService naming, CancellationToken ct = default)
    {
        var configuredRoots = await roots.GetAllAsync();
        return await ResolveAsync(audiobook, destinationPath, destinationRoot, configuredRoots,
            roots, configuration, fileSystem, naming, ct);
    }

    // Reuse root data only within this planning phase. Mutation authorization
    // remains a separate, fresh check under the mutation coordinator.
    public static async Task<Plan> ResolveAsync(
        Audiobook audiobook, string? destinationPath, string? destinationRoot,
        IReadOnlyCollection<RootFolder> configuredRoots,
        IRootFolderService roots, IConfigurationService configuration, IFileSystem fileSystem,
        IFileNamingService naming, CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        ApplicationSettings? settings = null;
        if (configuredRoots.Count == 0 || string.IsNullOrWhiteSpace(destinationPath))
            settings = await configuration.GetApplicationSettingsAsync();
        ct.ThrowIfCancellationRequested();

        var allowedRoots = FileUtils.GetValidMutationRootsForCurrentOs(configuredRoots.Count > 0
            ? configuredRoots.Select(root => root.Path) : [settings!.OutputPath]);
        string? selectedRoot = null;
        if (!string.IsNullOrWhiteSpace(destinationRoot))
        {
            if (FileUtils.HasLeadingWhitespaceBeforeRootedPath(destinationRoot)
                || !FileUtils.TryNormalizeUserProvidedDirectoryPathForCurrentOs(destinationRoot,
                    out var normalizedRoot, out _, rejectParentTraversal: true)
                || !fileSystem.TryValidateMutationTarget(normalizedRoot, allowedRoots, out normalizedRoot, out _))
                return new(null, null, "destination_path_outside_roots", "DestinationRoot must identify a configured library root.", destinationRoot);
            selectedRoot = normalizedRoot;
        }

        var candidate = destinationPath;
        // A destination that IS a configured root is a root selection, not the book's
        // folder. No audiobook may claim a root as its BasePath: every later add aimed
        // at that root would be refused and imports would land files loose in the root.
        if (!string.IsNullOrWhiteSpace(candidate)
            && !FileUtils.HasLeadingWhitespaceBeforeRootedPath(candidate)
            && FileUtils.TryNormalizeUserProvidedDirectoryPathForCurrentOs(candidate,
                out var requested, out _, rejectParentTraversal: true)
            && ExactRoot(requested, allowedRoots) is { } requestedRoot
            && (selectedRoot == null || ExactRoot(selectedRoot, [requestedRoot]) != null))
        {
            selectedRoot ??= requestedRoot;
            candidate = null;
        }

        var generated = string.IsNullOrWhiteSpace(candidate);
        if (generated)
        {
            settings ??= await configuration.GetApplicationSettingsAsync();
            ct.ThrowIfCancellationRequested();
            var defaultRoot = selectedRoot == null ? await roots.GetDefaultAsync() : null;
            ct.ThrowIfCancellationRequested();
            selectedRoot ??= defaultRoot?.Path ?? settings!.OutputPath;
            candidate = Path.Join(selectedRoot, Render(audiobook, settings!, naming));
        }

        if (FileUtils.HasLeadingWhitespaceBeforeRootedPath(candidate))
            return new(null, null, "destination_path_invalid", "DestinationPath is invalid: leading whitespace before an absolute path is not allowed.", candidate);
        if (!FileUtils.TryNormalizeUserProvidedDirectoryPathForCurrentOs(candidate!,
                out var normalized, out var reason, rejectParentTraversal: true))
            return new(null, null, "destination_path_invalid", $"DestinationPath is invalid: {reason}", candidate);
        if (allowedRoots.Count == 0 || !fileSystem.TryValidateMutationTarget(normalized, allowedRoots, out normalized, out _))
            return new(null, null, "destination_path_outside_roots", "DestinationPath must be inside a configured root folder or output path", normalized);
        if (selectedRoot != null && !fileSystem.TryValidateMutationTarget(normalized, [selectedRoot], out _, out _))
            return new(null, null, "destination_path_outside_roots", "DestinationPath must be inside DestinationRoot.", normalized);
        return new(normalized, selectedRoot);
    }

    // Exact canonical spelling is the conservative test: a root selection arrives as the
    // root's stored path. A case-alias spelling skips this and is validated as before.
    private static string? ExactRoot(string path, IReadOnlyCollection<string> roots)
    {
        var canonical = Canonical(path);
        return roots.FirstOrDefault(root => string.Equals(Canonical(root), canonical, StringComparison.Ordinal));

        static string Canonical(string value) =>
            FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(value, out var normalized, out _)
                ? normalized : value;
    }

    public static string Render(Audiobook audiobook, ApplicationSettings settings, IFileNamingService naming, bool isMultiFile = false)
    {
        var pattern = ResolvePatterns(settings, isMultiFile).DirectoryPattern;
        return naming.ApplyNamingPattern(pattern, AudiobookNamingTokens.ForBook(audiobook), false);
    }

    // The folder is rendered once from book metadata, independently of the
    // individual file's media tags, numbering, or collision reservation.
    public static string RenderFile(
        ApplicationSettings settings, IFileNamingService naming,
        Audiobook audiobook, string extension,
        bool isMultiFile, int? sequenceSuffix = null,
        AudioMetadata? media = null, int? diskNumber = null,
        int? chapterNumber = null, string? fallbackTitle = null)
    {
        var patterns = ResolvePatterns(settings, isMultiFile);
        var variables = AudiobookNamingTokens.ForBook(audiobook, media, diskNumber, chapterNumber, fallbackTitle);
        var relative = naming.ApplyNamingPattern(patterns.FilePattern, variables,
            treatAsFilename: !patterns.Legacy && !AllowsSubfolders(patterns.FilePattern));
        if (isMultiFile && sequenceSuffix.HasValue && !HasNumberTokens(patterns.FilePattern))
            relative = FileUtils.AppendSequenceSuffix(relative, sequenceSuffix.Value);
        if (!relative.EndsWith(extension, StringComparison.OrdinalIgnoreCase))
            relative += extension;
        return relative;
    }

    private static (string DirectoryPattern, string FilePattern, bool Legacy) ResolvePatterns(
        ApplicationSettings settings, bool isMultiFile)
    {
        var file = isMultiFile ? settings.MultiFileNamingPattern : settings.FileNamingPattern;
        if (string.IsNullOrWhiteSpace(settings.FolderNamingPattern))
        {
            // A normal add has no media batch yet. Establish the logical
            // folder from the single-file pattern for every workflow.
            var single = string.IsNullOrWhiteSpace(settings.FileNamingPattern)
                ? "{Author}/{Title}/{Title}" : settings.FileNamingPattern;
            var legacy = SplitLegacyPattern(single);
            if (!isMultiFile || string.IsNullOrWhiteSpace(file))
                return (legacy.DirectoryPattern, legacy.FilePattern, true);

            // Keep directories specific to the multi-file layout below the
            // established book placement, rather than stripping them away.
            var folderParts = SplitPatternParts(legacy.DirectoryPattern);
            var multiParts = SplitPatternParts(file);
            var prefixLength = 0;
            while (prefixLength < folderParts.Length && prefixLength < multiParts.Length - 1
                && string.Equals(NormalizeTokenNames(folderParts[prefixLength]),
                    NormalizeTokenNames(multiParts[prefixLength]), StringComparison.Ordinal))
                prefixLength++;
            return (legacy.DirectoryPattern,
                multiParts.Length == 0 ? "{Title}" : string.Join("/", multiParts.Skip(prefixLength)), true);
        }
        // Book tokens already omit media numbering. Let the shared renderer
        // remove empty optional components, including their brackets/separators.
        return (settings.FolderNamingPattern, string.IsNullOrWhiteSpace(file) ? "{Title}" : file, false);
    }

    private static bool HasNumberTokens(string pattern) =>
        pattern.Contains("DiskNumber", StringComparison.OrdinalIgnoreCase)
        || pattern.Contains("ChapterNumber", StringComparison.OrdinalIgnoreCase);

    private static bool AllowsSubfolders(string pattern) =>
        HasNumberTokens(pattern) || pattern.Contains('/') || pattern.Contains('\\');

    // Split before rendering. Rendering the entire legacy path can collapse adjacent
    // identical title components, and file-specific folders must not become BasePath.
    private static (string DirectoryPattern, string FilePattern) SplitLegacyPattern(string pattern)
    {
        var parts = SplitPatternParts(pattern);
        if (parts.Length == 0)
            return (string.Empty, "{Title}");
        var firstFilePart = parts.Length - 1;
        for (var i = 0; i < firstFilePart; i++)
        {
            if (Regex.IsMatch(parts[i], @"\{(?:DiskNumber|ChapterNumber|Quality)(?::[^}]+)?\}", RegexOptions.IgnoreCase))
            {
                firstFilePart = i;
                break;
            }
        }
        return (string.Join("/", parts.Take(firstFilePart)),
            string.Join("/", parts.Skip(firstFilePart)));
    }

    private static string[] SplitPatternParts(string pattern) =>
        pattern.Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries);

    private static string NormalizeTokenNames(string part) =>
        Regex.Replace(part, @"\{[^}:]+", match => match.Value.ToUpperInvariant());
}
