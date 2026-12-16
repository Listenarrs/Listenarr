/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 */
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Library.Scanning;

[Trait("Name", "ScanFileDiscoveryMetadataMatchTests")]
[Trait("Category", "Infrastructure")]
public sealed class ScanFileDiscoveryMetadataMatchTests : BaseTests
{
    private const string Haggard = "H. Rider Haggard";

    [Fact]
    public void MetadataMatchesAudiobook_TagTitleWithSubtitle_MatchesShortRecordTitle()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "She: A History of Adventure", artist: Haggard);

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_TagTitleSharingWordPrefix_DoesNotMatch()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "She and Allan", artist: Haggard);

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_RecordTitleOnlyInTagSubtitle_DoesNotMatch()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "Ayesha: The Return of She", artist: Haggard);

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_RecordTitleAtEndOfTagSubtitle_DoesNotMatch()
    {
        var record = Record("Allan Quatermain", Haggard);
        var tag = Tag(
            title: "Marie: An Episode in the Life of the Late Allan Quatermain",
            artist: Haggard);

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_RecordTitleBeforeTagSubtitle_Matches()
    {
        var record = Record("Marie", Haggard);
        var tag = Tag(
            title: "Marie: An Episode in the Life of the Late Allan Quatermain",
            artist: Haggard);

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_TagSubtitleWithSeriesBookNumber_Matches()
    {
        var record = Record("A Dance with Dragons", "George R.R. Martin");
        var tag = Tag(
            title: "A Dance with Dragons: A Song of Ice and Fire, Book 5",
            artist: "George R. R. Martin");

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_RecordTitleWithSubtitle_MatchesShortTagTitle()
    {
        var record = Record("She: A History of Adventure", Haggard);
        var tag = Tag(title: "She", artist: Haggard);

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_SharedSeriesPrefixOnBothSides_DoesNotMatch()
    {
        var record = Record("Star Wars: Thrawn", "Timothy Zahn");
        var tag = Tag(title: "Star Wars: Heir to the Empire", artist: "Timothy Zahn");

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_RecordTitleWithParentheticalQualifier_Matches()
    {
        var record = Record("Dracula (Unabridged)", "Bram Stoker");
        var tag = Tag(title: "Dracula", artist: "Bram Stoker");

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_TitleMatchWithDifferentAuthor_DoesNotMatch()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "She", artist: "Someone Else");

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_AuthorMatchWithDifferentTitle_DoesNotMatch()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "King Solomon's Mines", artist: Haggard);

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_EqualAsinWithUnrelatedTitles_Matches()
    {
        var record = Record("She", Haggard, asin: "B00ABC1234");
        var tag = Tag(
            title: "Completely Different",
            artist: "Someone Else",
            asin: "B00ABC1234");

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_NoAsinOnEitherSide_MatchesOnTitleAndAuthor()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "She", artist: Haggard);

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_NoAsinOnEitherSide_RejectsTitleMismatch()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "Allan Quatermain", artist: Haggard);

        Assert.False(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_TitleInAlbumTag_Matches()
    {
        var record = Record("She", Haggard);
        var tag = Tag(title: "Chapter 01", artist: Haggard, album: "She");

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    [Fact]
    public void MetadataMatchesAudiobook_RecordSubtitleField_MatchesCombinedTagTitle()
    {
        var record = Record("Dune", "Frank Herbert", subtitle: "House Atreides");
        var tag = Tag(title: "Dune: House Atreides", artist: "Frank Herbert");

        Assert.True(ScanFileDiscovery.MetadataMatchesAudiobook(tag, record));
    }

    private static Audiobook Record(
        string title,
        string author,
        string? subtitle = null,
        string? asin = null)
    {
        var builder = new AudiobookBuilder()
            .WithTitle(title)
            .WithAuthor(author);
        if (subtitle != null)
        {
            builder.WithSubtitle(subtitle);
        }

        if (asin != null)
        {
            builder.WithAsin(asin);
        }

        return builder.Build();
    }

    private static AudioMetadata Tag(
        string title,
        string artist,
        string album = "",
        string? asin = null)
    {
        return new AudioMetadata
        {
            Title = title,
            Artist = artist,
            AlbumArtist = artist,
            Album = album,
            Asin = asin
        };
    }
}
