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
            if (bestExisting is null || ImportQualityEvaluator.IsAcceptable(input, bestExisting.Value, profile))
            {
                bestExisting = input;
            }
        }

        return bestExisting;
    }
}
