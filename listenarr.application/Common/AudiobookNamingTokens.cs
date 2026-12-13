using System.Globalization;
using Listenarr.Domain.Common;

namespace Listenarr.Application.Common;

/// <summary>
/// Canonical naming tokens. Catalog identity is independent of the particular audio
/// file being imported; only media quality and disc/chapter numbering are file-specific.
/// The naming service owns sanitization and pattern rendering.
/// </summary>
internal static class AudiobookNamingTokens
{
    public static Dictionary<string, object> ForBook(
        Audiobook book,
        AudioMetadata? media = null,
        int? diskNumber = null,
        int? chapterNumber = null,
        string? fallbackTitle = null)
    {
        return Create(
            FirstNonEmpty(AuthorCredits.Primary(book.Authors ?? []), media == null ? null : ChooseAudioAuthor(media)),
            FirstNonEmpty(book.Title, media?.Title, fallbackTitle),
            book.Subtitle, book.Edition, book.Series, book.SeriesNumber,
            string.Join(", ", (book.Narrators ?? []).Where(n => !string.IsNullOrWhiteSpace(n))),
            book.Publisher, book.Language, book.Asin, book.PublishYear,
            FirstNonEmpty(MediaQuality(media), book.Quality),
            diskNumber, chapterNumber);
    }

    public static Dictionary<string, object> ForCatalog(AudibleBookMetadata metadata) =>
        ForBook(metadata.ToAudiobook());

    public static Dictionary<string, object> ForAudio(AudioMetadata metadata)
    {
        return Create(
            ChooseAudioAuthor(metadata),
            metadata.Title, metadata.Subtitle, metadata.Edition, metadata.Series,
            metadata.SeriesPosition?.ToString(CultureInfo.InvariantCulture),
            metadata.Narrator, metadata.Publisher, metadata.Language, metadata.Asin,
            metadata.Year?.ToString(CultureInfo.InvariantCulture),
            FirstNonEmpty(MediaQuality(metadata),
                metadata.AdditionalData.TryGetValue("Quality", out var quality) ? quality?.ToString() : null),
            metadata.DiscNumber, metadata.TrackNumber);
    }

    private static Dictionary<string, object> Create(
        string? author, string? title, string? subtitle, string? edition,
        string? series, string? seriesNumber, string? narrator, string? publisher,
        string? language, string? asin, string? year, string? quality,
        int? diskNumber, int? chapterNumber) => new(StringComparer.OrdinalIgnoreCase)
        {
            ["Author"] = FirstNonEmpty(author, "Unknown Author"),
            ["Title"] = FirstNonEmpty(title, "Unknown Title"),
            ["Subtitle"] = subtitle ?? string.Empty,
            ["Edition"] = edition ?? string.Empty,
            ["Series"] = series ?? string.Empty,
            ["SeriesNumber"] = seriesNumber ?? string.Empty,
            ["Narrator"] = narrator ?? string.Empty,
            ["Publisher"] = publisher ?? string.Empty,
            ["Language"] = language ?? string.Empty,
            ["Asin"] = asin ?? string.Empty,
            ["Year"] = year ?? string.Empty,
            ["Quality"] = quality ?? string.Empty,
            ["DiskNumber"] = diskNumber is > 0 ? (object)diskNumber.Value : string.Empty,
            ["ChapterNumber"] = chapterNumber is > 0 ? (object)chapterNumber.Value : string.Empty
        };

    // ffprobe reports bits per second; the displayed quality token is in kilobits per second.
    private static string? MediaQuality(AudioMetadata? metadata) =>
        metadata?.BitRate is int bitRate && bitRate > 0
            ? (bitRate / 1000).ToString(CultureInfo.InvariantCulture) + "kbps"
            : metadata?.Format;

    private static string FirstNonEmpty(params string?[] candidates) =>
        candidates.FirstOrDefault(candidate => !string.IsNullOrWhiteSpace(candidate)) ?? string.Empty;

    // Audio-only callers have no catalog identity; retain the existing noisy-tag heuristic.
    private static string ChooseAudioAuthor(AudioMetadata metadata)
    {
        var primary = NonNarratorAuthorCandidate(metadata.Artist, metadata.Narrator);
        var alternate = NonNarratorAuthorCandidate(metadata.AlbumArtist, metadata.Narrator);
        if (string.IsNullOrWhiteSpace(primary))
            return alternate;

        if (!string.IsNullOrWhiteSpace(metadata.Title)
            && (primary.Contains(metadata.Title, StringComparison.OrdinalIgnoreCase)
                || (!string.IsNullOrWhiteSpace(metadata.Series)
                    && string.Equals(primary, metadata.Series, StringComparison.OrdinalIgnoreCase))))
            return FirstNonEmpty(alternate, primary);

        return primary;
    }

    private static string NonNarratorAuthorCandidate(string? candidate, string? narrator)
    {
        var trimmed = candidate?.Trim() ?? string.Empty;
        return string.Equals(trimmed, narrator?.Trim(), StringComparison.OrdinalIgnoreCase)
            ? string.Empty
            : trimmed;
    }
}
