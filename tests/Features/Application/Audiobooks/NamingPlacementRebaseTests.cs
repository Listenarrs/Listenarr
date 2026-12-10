using Listenarr.Api.Dtos.ManualImport;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Tests.Features.Application.Audiobooks;

[Trait("Name", nameof(NamingPlacementRebaseTests))]
[Trait("Category", "Naming")]
public sealed class NamingPlacementRebaseTests : BaseTests
{
    [Theory]
    [InlineData("{Author}/{Title}", "{Title}", "Author/Book")]
    [InlineData("", "{Author}/{Title}/audio", "Author/Book")]
    [InlineData("", "{Author}/{Title}/{Title}", "Author/Book")]
    [InlineData("", "{Author}/{Title}/Disc {DiskNumber:00}/Part {ChapterNumber:00}", "Author/Book")]
    [InlineData("", "{Title}", "")]
    [InlineData("", "{Author}\\{Title}\\audio", "Author/Book")]
    [InlineData("{Author}/{Title} - {Subtitle}", "{Title}", "Author/Book - Subtitle")]
    [InlineData("", "{Author}/{Title} - {Subtitle}/audio", "Author/Book - Subtitle")]
    public void DirectoryPreview_UsesTheCurrentNamingService(string folder, string file, string expected)
    {
        var book = new Audiobook { Title = "Book", Subtitle = "Subtitle", Authors = ["Author"] };
        var settings = new ApplicationSettings { FolderNamingPattern = folder, FileNamingPattern = file };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        Assert.Equal(expected.Replace('/', Path.DirectorySeparatorChar), AudiobookDestinationPlanner.Render(book, settings, naming));
    }

    [Fact]
    public async Task ManualPlanning_UsesBookBasePathAndPreservesDiscDirectory()
    {
        var root = FileService.GetTempDirectory("placement-root");
        var bookPath = Path.Join(root, "Favorites", "Custom book");
        var book = new Audiobook { Title = "Book", Subtitle = "Subtitle", Authors = ["Author"], BasePath = bookPath };
        var settings = new ApplicationSettings
        {
            OutputPath = root,
            FolderNamingPattern = "{Author}/{Title}",
            MultiFileNamingPattern = "Disc {DiskNumber:00}/Part {ChapterNumber:00}"
        };
        var planner = new ManualImportPathPlanner(_provider.GetRequiredService<IFileNamingService>());
        var result = await planner.GeneratePathAsync(book, new AudioMetadata(), new ManualImportItemDto
        {
            FullPath = Path.Join(root, "part1.wav"),
            DiskNumberHint = 1,
            ChapterNumberHint = 1
        }, bookPath, [], settings, FileSystemPathSemantics.CurrentHostDefault, true);
        Assert.Equal(Path.Join(bookPath, "Disc 01", "Part 01.wav"), result.DestinationPath);
        Assert.Equal(bookPath, result.AudiobookBasePath);
    }

    [Fact]
    public async Task Ownership_RejectsSiblingDirectoryWithinSameLibraryRoot()
    {
        var root = FileService.GetTempDirectory("owned-placement");
        var outside = FileService.GetTempDirectory("outside-placement");
        await AddAuthorizedRootAsync(root);
        var book = new Audiobook { Title = "Ownership", BasePath = Path.Join(root, "book") };
        var saved = await _audiobookRepository.AddAsync(book);
        var service = _provider.GetRequiredService<IAudiobookFileService>();
        var permitted = await service.CheckAudiobookFileOwnershipAsync(saved, Path.Join(book.BasePath, "part1.wav"));
        Assert.Equal(AudiobookFileOwnershipCheckOutcome.Available, permitted.Outcome);
        var sibling = await service.CheckAudiobookFileOwnershipAsync(saved, Path.Join(root, "another-book", "part1.wav"));
        Assert.NotEqual(AudiobookFileOwnershipCheckOutcome.Available, sibling.Outcome);
        var spoofed = new Audiobook { Id = saved.Id, BasePath = outside };
        var rejected = await service.CheckAudiobookFileOwnershipAsync(spoofed, Path.Join(outside, "part1.wav"));
        Assert.Equal(AudiobookFileOwnershipCheckOutcome.IdentityUnavailable, rejected.Outcome);
        Assert.Empty(await _audiobookFileRepository.GetByAudiobookIdAsync(saved.Id));
    }

    [Fact]
    public void DirectoryPreview_UsesTheSamePrimaryAuthorAsManualNaming()
    {
        var book = new Audiobook { Title = "Book", Authors = ["First Author", "Second Author"] };
        var settings = new ApplicationSettings { FolderNamingPattern = "{Author}/{Title}" };
        var naming = _provider.GetRequiredService<IFileNamingService>();
        Assert.Equal(Path.Join("First Author", "Book"), AudiobookDestinationPlanner.Render(book, settings, naming));
    }

    [Fact]
    public async Task RootReassignment_PreservesRelativeBookDirectory()
    {
        var source = await AddAuthorizedRootAsync(FileService.GetTempDirectory("future-source"));
        var target = await AddAuthorizedRootAsync(FileService.GetTempDirectory("future-target"), "Target");
        var relative = Path.Join("Favorites", "Book");
        var book = await _audiobookRepository.AddAsync(new Audiobook { Title = "Future placement", BasePath = Path.Join(source.Path, relative) });
        var semantics = new FileSystemPathSemantics(FileSystemPathSemantics.CurrentHostDefault.Syntax, source.ResolvedCaseSensitivity);
        Assert.True(await _rootFolderRepository.HasAudiobooksUnderPathAsync(source.Path, semantics));
        Assert.Contains(await _rootFolderRepository.GetAudiobooksUnderPathAsync(source.Path, semantics), row => row.Id == book.Id);
        await _provider.GetRequiredService<IRootFolderService>().DeleteAsync(source.Id, target.Id);
        var current = await _audiobookRepository.GetByIdSnapshotAsync(book.Id);
        Assert.Equal(Path.Join(target.Path, relative), current!.BasePath);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MetadataUpdate_PreservesBasePathForEquivalentPathsAndRejectsInvalidPaths(bool invalid)
    {
        var root = FileService.GetTempDirectory("metadata-placement-root");
        await AddAuthorizedRootAsync(root);
        var book = await _audiobookRepository.AddAsync(new Audiobook
        {
            Title = "Before",
            BasePath = root
        });
        var result = await _provider.GetRequiredService<LibraryUpdateWorkflow>().UpdateAsync(book.Id,
            new AudiobookUpdateRequest { Title = "After", BasePath = invalid ? "\0" : root + Path.DirectorySeparatorChar });
        if (invalid) Assert.IsType<BadRequestObjectResult>(result);
        else Assert.IsType<OkObjectResult>(result);
        var current = await _audiobookRepository.GetByIdSnapshotAsync(book.Id);
        Assert.Equal(invalid ? "Before" : "After", current!.Title);
        Assert.Equal(root, current.BasePath);
    }
}
