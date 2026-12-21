using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

[Trait("Name", "UnmatchedScanProcessorTests")]
[Trait("Category", "Metadata")]
public sealed class UnmatchedScanProcessorTests : BaseTests
{
    [Fact]
    public void KnownNarrators_IncludeEveryTrack_WithoutDiscardingTheRepresentative()
    {
        var metadata = new Dictionary<string, PathParsedMetadata>
        {
            ["01.mp3"] = new() { Narrator = "Stephen Fry" },
            ["02.mp3"] = new() { Narrator = " Jim Dale " },
            ["03.mp3"] = new() { Narrator = "stephen fry" }
        };
        Assert.Equal(["Stephen Fry", "Jim Dale"], UnmatchedScanProcessor.GetKnownNarrators(metadata.Keys, metadata, "Stephen Fry"));
    }

    [Fact]
    public void CompleteDuration_SumsAllTracks_NotJustTheRepresentative()
    {
        var metadata = new Dictionary<string, PathParsedMetadata>
        {
            ["01.mp3"] = new() { DurationSeconds = 3600.25 },
            ["02.mp3"] = new() { DurationSeconds = 1800.5 }
        };
        Assert.Equal(5400.75, UnmatchedScanProcessor.GetCompleteDurationSeconds(["01.mp3", "02.mp3"], metadata));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0d)]
    [InlineData(-1d)]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    public void PartialDuration_IsUnknown_WhenAnyTrackCannotBeMeasured(double? duration)
    {
        var metadata = new Dictionary<string, PathParsedMetadata>
        {
            ["01.mp3"] = new() { DurationSeconds = 3600 },
            ["02.mp3"] = new() { DurationSeconds = duration }
        };
        Assert.Null(UnmatchedScanProcessor.GetCompleteDurationSeconds(["01.mp3", "02.mp3"], metadata));
        Assert.Null(UnmatchedScanProcessor.GetCompleteDurationSeconds(["01.mp3", "missing.mp3"], metadata));
    }

    [Fact]
    public void MissingOrOverflowedDuration_IsUnknown()
    {
        Assert.Null(UnmatchedScanProcessor.GetCompleteDurationSeconds(["01.mp3"], null));
        Assert.Null(UnmatchedScanProcessor.GetCompleteDurationSeconds([], new Dictionary<string, PathParsedMetadata>()));
        var metadata = new Dictionary<string, PathParsedMetadata>
        {
            ["01.mp3"] = new() { DurationSeconds = double.MaxValue },
            ["02.mp3"] = new() { DurationSeconds = double.MaxValue }
        };
        Assert.Null(UnmatchedScanProcessor.GetCompleteDurationSeconds(["01.mp3", "02.mp3"], metadata));
    }
}
