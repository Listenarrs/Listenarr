using Listenarr.Domain.Common;

namespace Listenarr.Application.Downloads.Import;

public partial class DownloadImportService
{
    private static AudioQualityInput? ResolveBestExistingQuality(
        Audiobook audiobook,
        QualityProfile? profile)
    {
        AudioQualityInput? bestExisting = null;
        foreach (var file in audiobook.Files ?? [])
        {
            var input = ImportQualityEvaluator.FromFile(file);
            // An unknown bitrate may pass the import gate, but it cannot
            // displace a known bitrate when choosing the comparison point.
            if (bestExisting is { BitrateBitsPerSecond: > 0 }
                && input.BitrateBitsPerSecond is not > 0
                && !QualityMatcher.IsLossless(input)
                && !QualityMatcher.Match(input, profile).IsMatch)
            {
                continue;
            }

            if (bestExisting is null || ImportQualityEvaluator.IsAcceptable(input, bestExisting.Value, profile))
            {
                bestExisting = input;
            }
        }

        return bestExisting;
    }
}
