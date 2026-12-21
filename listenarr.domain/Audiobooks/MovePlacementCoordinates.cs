using Listenarr.Domain.Common;

namespace Listenarr.Domain.Audiobooks;

/// <summary>
/// Durable logical endpoints for a move whose physical manifest may be rooted
/// deeper than the audiobook's placement. They never grant filesystem authority.
/// </summary>
public sealed record MovePlacementCoordinates(string SourceBasePath, string TargetBasePath)
{
    public bool MatchesPhysicalEndpoints(
        string source,
        string target,
        FileSystemPathSemantics sourceSemantics,
        FileSystemPathSemantics targetSemantics)
    {
        try
        {
            return TryMapPhysicalTarget(source, sourceSemantics, targetSemantics, out var mapped)
                && FileSystemPathIdentity.AreEquivalent(mapped, target, targetSemantics);
        }
        catch (Exception exception) when (exception is ArgumentException
            or InvalidOperationException or NotSupportedException or PathTooLongException
            or System.Security.SecurityException)
        {
            return false;
        }
    }

    public bool TryMapPhysicalTarget(
        string source,
        FileSystemPathSemantics sourceSemantics,
        FileSystemPathSemantics targetSemantics,
        out string target)
    {
        target = string.Empty;
        if (string.IsNullOrWhiteSpace(SourceBasePath)
            || string.IsNullOrWhiteSpace(TargetBasePath))
            return false;

        try
        {
            if (!FileSystemPathIdentity.TryGetRelativePathWithinBase(
                    SourceBasePath, source, sourceSemantics, out var relative))
                return false;

            if (relative.Length == 0)
            {
                target = FileSystemPathIdentity.Canonicalize(TargetBasePath, targetSemantics.Syntax);
                return true;
            }

            return FileSystemPathIdentity.TryResolveRelativePathWithinBase(
                       TargetBasePath,
                       FileSystemPathIdentity.ConvertRelativePathSyntax(
                           relative, sourceSemantics.Syntax, targetSemantics.Syntax),
                       targetSemantics, out target);
        }
        catch (Exception exception) when (exception is ArgumentException
            or InvalidOperationException or NotSupportedException or PathTooLongException
            or System.Security.SecurityException)
        {
            return false;
        }
    }
}
