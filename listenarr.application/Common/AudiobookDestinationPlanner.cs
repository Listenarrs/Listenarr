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
        var generated = string.IsNullOrWhiteSpace(candidate);
        if (generated)
        {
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

    public static string Render(Audiobook audiobook, ApplicationSettings settings, IFileNamingService naming)
    {
        var variables = AudiobookNamingTokens.ForBook(audiobook);
        if (!string.IsNullOrWhiteSpace(settings.FolderNamingPattern))
        {
            var pattern = Regex.Replace(settings.FolderNamingPattern, @"\{(?:DiskNumber|ChapterNumber)[^}]*\}", string.Empty, RegexOptions.IgnoreCase);
            return naming.ApplyNamingPattern(pattern, variables, false);
        }
        var filePattern = string.IsNullOrWhiteSpace(settings.FileNamingPattern)
            ? "{Author}/{Title}/{Title}" : settings.FileNamingPattern;
        var parts = SplitLegacyPattern(filePattern);
        return naming.ApplyNamingPattern(parts.DirectoryPattern, variables, false);
    }

    // Split before rendering. Rendering the entire legacy path can collapse adjacent
    // identical title components, and file-specific folders must not become BasePath.
    public static (string DirectoryPattern, string FilePattern) SplitLegacyPattern(string pattern)
    {
        var parts = pattern.Split(['/', '\\'], StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0)
            return (string.Empty, "{Title}");
        var firstFilePart = parts.Length - 1;
        for (var i = 0; i < firstFilePart; i++)
        {
            if (Regex.IsMatch(parts[i], @"\{(?:DiskNumber|ChapterNumber)(?::[^}]+)?\}", RegexOptions.IgnoreCase))
            {
                firstFilePart = i;
                break;
            }
        }
        return (string.Join("/", parts.Take(firstFilePart)),
            string.Join("/", parts.Skip(firstFilePart)));
    }
}
