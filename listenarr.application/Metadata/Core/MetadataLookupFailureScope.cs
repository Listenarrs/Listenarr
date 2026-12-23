using System.Net;

namespace Listenarr.Application.Metadata.Core;

/// <summary>
/// Preserves failure information for callers that must distinguish missing metadata from
/// provider failures, while retaining providers' existing nullable response contracts.
/// </summary>
public sealed class MetadataLookupFailureScope : IDisposable
{
    private static readonly AsyncLocal<MetadataLookupFailureScope?> Current = new();
    private readonly MetadataLookupFailureScope? _previous;
    private int _failed;

    private MetadataLookupFailureScope()
    {
        _previous = Current.Value;
        Current.Value = this;
    }

    public bool HasFailure => Volatile.Read(ref _failed) != 0;

    public static MetadataLookupFailureScope Begin() => new();

    public static void ReportFailure(HttpStatusCode? statusCode = null)
    {
        if (statusCode is HttpStatusCode.NotFound or HttpStatusCode.Gone)
        {
            return;
        }

        for (var scope = Current.Value; scope != null; scope = scope._previous)
        {
            Interlocked.Exchange(ref scope._failed, 1);
        }
    }

    public void Dispose() => Current.Value = _previous;
}
