using Listenarr.Application.Common.Exceptions;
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

    private static ApplicationConflictException Review(string message) =>
        new("replacement_review", message);

    private async Task<List<UpgradeFile>> InspectOriginalsAsync(Audiobook book, bool enabled, CancellationToken ct)
    {
        if (!enabled) throw Review("Metadata processing is required to verify a replacement.");
        var originals = new List<UpgradeFile>();
        foreach (var file in book.Files!)
        {
            if (string.IsNullOrEmpty(file.Path) || !FileUtils.IsAudioFile(file.Path))
                throw Review("Cannot identify original audio.");
            var owner = await audiobookFileService.CheckAudiobookFileOwnershipAsync(book, file.Path, cancellationToken: ct);
            if (owner.Outcome != AudiobookFileOwnershipCheckOutcome.AlreadyOwnedByAudiobook ||
                owner.ExistingFile?.Id != file.Id)
                throw Review("Cannot establish exclusive ownership of original audio.");
            var proof = await ResolvePublishableSourceProofAsync(file.Path, ct);
            var metadata = await metadataService.ExtractFileMetadataAsync(file.Path);
            if (!proof.HasValue || metadata == null)
                throw Review("Cannot verify original audio.");
            originals.Add(new(file.Path, file.Path, proof.Value, metadata));
        }
        return originals;
    }

    internal static bool IsCompleteUpgrade(AudioMetadata[] existing, AudioMetadata[] candidates, QualityProfile? profile)
    {
        if (existing.Length == 0 || candidates.Length == 0 ||
            existing.Concat(candidates).Any(m => !m.HasAudioStream || m.Duration <= TimeSpan.Zero ||
                string.IsNullOrWhiteSpace(m.Codec)))
            throw Review("Audio stream, codec or duration could not be verified.");

        int Rank(AudioMetadata m)
        {
            var input = ImportQualityEvaluator.FromMetadata(m, string.Empty);
            if (!QualityMatcher.IsLossless(input) && m.BitRate is not > 0)
                throw Review("Unknown lossy bitrate.");
            if (profile?.Qualities is { Count: > 0 })
            {
                var match = QualityMatcher.Match(input, profile);
                if (match.IsMatch) return match.Rung!.Priority;
                if (match.Kind == QualityMatchKind.NoBitrateRung) return int.MaxValue;
                throw Review("Quality cannot be ranked by this profile.");
            }
            return QualityMatcher.IsLossless(input) ? int.MinValue : -m.BitRate!.Value;
        }

        if (profile?.Qualities is { Count: > 0 } && profile.Qualities.All(q => !q.Allowed)) return false;
        if (candidates.Max(Rank) >= existing.Min(Rank)) return false;

        var all = existing.Concat(candidates).ToArray();
        foreach (var field in new Func<AudioMetadata, string?>[] { m => m.Asin, m => m.Edition, m => m.Narrator, m => m.Language, m => m.Isbn, m => m.Album })
        {
            if (all.Select(field).Where(x => !string.IsNullOrWhiteSpace(x))
                .Distinct(StringComparer.OrdinalIgnoreCase).Skip(1).Any())
                throw Review("Edition metadata differs between releases.");
        }

        var seconds = existing.Sum(m => m.Duration.TotalSeconds);
        // Bound encoder padding even on long books. Do not accept a percentage-sized missing chapter.
        if (Math.Abs(seconds - candidates.Sum(m => m.Duration.TotalSeconds)) >
            Math.Min(5, Math.Min(seconds * 0.01, 0.1 * (existing.Length + candidates.Length))))
            throw Review("Aggregate duration does not match the original release.");
        if (existing.Any(m => m.TrackTotal.HasValue && m.TrackTotal != existing.Length) ||
            candidates.Any(m => m.DiscTotal > 1 || m.DiscNumber > 1 ||
                m.TrackTotal.HasValue && m.TrackTotal != candidates.Length) ||
            candidates.Length > 1 && !candidates.Select(m => m.TrackNumber ?? 0)
                .Order().SequenceEqual(Enumerable.Range(1, candidates.Length)))
            throw Review("Incomplete or ambiguous chapter sequence.");
        return true;
    }
}
