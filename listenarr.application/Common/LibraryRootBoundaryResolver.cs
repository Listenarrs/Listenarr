using Listenarr.Domain.Common;

namespace Listenarr.Application.Common;

/// <summary>Resolves configured path identity without granting mutation authority.</summary>
public static class LibraryRootBoundaryResolver
{
    public enum MatchState { Matched, Unmatched, InvalidPath, Unavailable }
    public sealed record Result(MatchState State, RootFolder? Root = null,
        FileSystemSemanticsResolution? Resolution = null);

    public static async Task<Result> ResolveAsync(
        string path, IReadOnlyCollection<RootFolder> roots,
        IFileSystemSemanticsResolver resolver, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        if (!FileSystemPathIdentity.TryDetectAbsoluteSyntaxForHost(path, out var syntax))
            return new(MatchState.InvalidPath);

        foreach (var root in roots
            .Where(candidate => !string.IsNullOrWhiteSpace(candidate.Path)
                && FileSystemPathIdentity.StoredBoundaryMayContainPath(
                    candidate.Path, path, syntax, candidate.CaseSensitivityMode))
            .OrderByDescending(candidate => candidate.Path.Length))
        {
            if (!FileSystemPathIdentity.TryCanonicalizeUnambiguousStoredAbsolutePathForHost(
                    root.Path, out var boundary, out _))
                return new(MatchState.Unavailable);
            var resolution = await resolver.ResolveAsync(boundary, root.CaseSensitivityMode, ct);
            if (resolution.State != PathIdentityState.Valid)
                return new(MatchState.Unavailable);
            if (FileSystemPathIdentity.IsSameOrInside(path, boundary, resolution.Semantics))
                return new(MatchState.Matched, root, resolution);
        }

        // Fallback policy, persisted/live agreement, and mutation authorization
        // belong to callers. In particular an unavailable nested root is not unmatched.
        return new(MatchState.Unmatched);
    }
}
