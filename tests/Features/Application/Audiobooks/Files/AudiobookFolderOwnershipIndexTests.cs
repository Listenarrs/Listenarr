using System.Diagnostics;
using Xunit.Abstractions;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Audiobooks.Files;

[Trait("Name", "AudiobookFolderOwnershipIndexTests")]
[Trait("Category", "Application")]
public sealed class AudiobookFolderOwnershipIndexTests(ITestOutputHelper output) : BaseTests
{
    [Theory]
    [InlineData(100)]
    [InlineData(1000)]
    [InlineData(10000)]
    public async Task PlanningScale_UsesSingleIndexInsteadOfRepeatedFullLibraryReads(int count)
    {
        var root = Path.GetFullPath("planning-scale");
        var books = Enumerable.Range(1, count).Select(id =>
            new AudiobookPathReferenceSnapshot(id, Path.Join(root, $"Book {id}"), null)).ToArray();
        var files = books.Select(book =>
            new AudiobookFilePathReferenceSnapshot(book.AudiobookId, "audio.m4b")).ToArray();
        var bookRepo = new Mock<IAudiobookRepository>(MockBehavior.Strict);
        var fileRepo = new Mock<IAudiobookFileRepository>(MockBehavior.Strict);
        bookRepo.Setup(repo => repo.GetOtherPathReferenceSnapshotsAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((int id, CancellationToken _) => books.Where(book => book.AudiobookId != id).ToList());
        fileRepo.Setup(repo => repo.GetOtherPathReferenceSnapshotsAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((int id, CancellationToken _) => files.Where(file => file.AudiobookId != id).ToList());
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        // Baseline uses the original algorithm. Cap the quadratic run at 1,000
        // entries; the 10,000-book case measures only the replacement.
        if (count <= 1000)
        {
            var baseline = Stopwatch.StartNew();
            foreach (var book in books)
                Assert.True(await AudiobookExclusiveFolderReference.IsExclusiveAsync(book.AudiobookId,
                    book.BasePath!, semantics, bookRepo.Object, fileRepo.Object, CancellationToken.None));
            output.WriteLine($"Baseline {count}: {baseline.Elapsed.TotalMilliseconds:F0} ms, {2 * count} reference queries (mock repositories).");
            bookRepo.Verify(repo => repo.GetOtherPathReferenceSnapshotsAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()), Times.Exactly(count));
            fileRepo.Verify(repo => repo.GetOtherPathReferenceSnapshotsAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()), Times.Exactly(count));
        }
        bookRepo.Invocations.Clear();
        fileRepo.Invocations.Clear();
        var elapsed = Stopwatch.StartNew();
        var index = new AudiobookFolderOwnershipIndex(books, files);
        foreach (var book in books)
            Assert.True(index.IsExclusive(book.AudiobookId, book.BasePath!, semantics, CancellationToken.None));
        output.WriteLine($"Indexed {count}: {elapsed.Elapsed.TotalMilliseconds:F0} ms, zero additional reference queries (preloaded snapshot).");
        bookRepo.VerifyNoOtherCalls();
        fileRepo.VerifyNoOtherCalls();
    }

    [Theory]
    [InlineData(FileSystemCaseSensitivity.Sensitive)]
    [InlineData(FileSystemCaseSensitivity.Insensitive)]
    public async Task Index_MatchesFreshConservativeOwnershipChecks(FileSystemCaseSensitivity sensitivity)
    {
        var root = Path.GetFullPath("ownership-parity");
        var semantics = new FileSystemPathSemantics(FileSystemPathSemantics.CurrentHostDefault.Syntax, sensitivity);
        var books = new List<AudiobookPathReferenceSnapshot>
        {
            new(1, Path.Join(root, "Book"), null),
            new(2, Path.Join(root, "Book", "Nested"), null),
            new(3, Path.Join(root, "BookSibling"), "audio.m4b"),
            new(4, Path.Join(root, "Other"), Path.Join(root, "BookSibling", "legacy.m4b")),
            new(5, Path.Join(root, "book"), null),
            new(6, Path.Join(root, "Unique"), null),
        };
        var files = new List<AudiobookFilePathReferenceSnapshot>
        {
            new(1, "audio.m4b"), new(1, "extra.m4b"), new(2, "nested.m4b"),
            new(3, "audio.m4b"), new(4, Path.Join(root, "BookSibling", "other.m4b")),
            new(5, "case.m4b"), new(6, null)
        };
        var bookRepo = new Mock<IAudiobookRepository>();
        var fileRepo = new Mock<IAudiobookFileRepository>();
        bookRepo.Setup(repo => repo.GetOtherPathReferenceSnapshotsAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((int id, CancellationToken _) => books.Where(book => book.AudiobookId != id).ToList());
        fileRepo.Setup(repo => repo.GetOtherPathReferenceSnapshotsAsync(It.IsAny<int>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync((int id, CancellationToken _) => files.Where(file => file.AudiobookId != id && file.Path != null).ToList());
        async Task VerifyParity()
        {
            var index = new AudiobookFolderOwnershipIndex(books.ToArray(), files.ToArray());
            foreach (var book in books)
            {
                var path = book.AudiobookId == 7 ? Path.Join(root, "Unique") : book.BasePath!;
                Assert.Equal(await AudiobookExclusiveFolderReference.IsExclusiveAsync(book.AudiobookId, path,
                    semantics, bookRepo.Object, fileRepo.Object, CancellationToken.None),
                    index.IsExclusive(book.AudiobookId, path, semantics, CancellationToken.None));
            }
        }
        await VerifyParity();
        // An unresolved reference blocks everyone except its owner.
        books.Add(new(7, "relative-legacy", null));
        await VerifyParity();
        files.Add(new(6, "../ambiguous.m4b"));
        await VerifyParity();
        files.Add(new(99, Path.Join(root, "Orphan", "audio.m4b")));
        await VerifyParity();
    }
}
