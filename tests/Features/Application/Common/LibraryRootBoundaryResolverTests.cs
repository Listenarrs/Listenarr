using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Common;

[Trait("Name", "LibraryRootBoundaryResolverTests")]
[Trait("Category", "Application")]
public sealed class LibraryRootBoundaryResolverTests : BaseTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ResolveAsync_NestedBoundaryWinsOrBlocksParent(bool unavailable)
    {
        var parent = Path.GetFullPath(Path.Join(Path.GetTempPath(), "root-boundary"));
        var nested = Path.Join(parent, "Nested");
        var path = Path.Join(nested, "Book");
        var resolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var semantics = FileSystemPathSemantics.CurrentHostDefault;
        resolver.Setup(value => value.ResolveAsync(nested, FileSystemCaseSensitivityMode.Auto, It.IsAny<CancellationToken>()))
            .Returns(new ValueTask<FileSystemSemanticsResolution>(new FileSystemSemanticsResolution(
                semantics, unavailable ? PathIdentityState.Unavailable : PathIdentityState.Valid, nested)));
        var roots = new[] { new RootFolder { Id = 1, Path = parent }, new RootFolder { Id = 2, Path = nested } };

        var result = await LibraryRootBoundaryResolver.ResolveAsync(path, roots, resolver.Object, default);

        Assert.Equal(unavailable ? LibraryRootBoundaryResolver.MatchState.Unavailable : LibraryRootBoundaryResolver.MatchState.Matched, result.State);
        if (!unavailable) Assert.Equal(2, result.Root!.Id);
        resolver.Verify(value => value.ResolveAsync(parent, It.IsAny<FileSystemCaseSensitivityMode>(), It.IsAny<CancellationToken>()), Times.Never);
    }

    [Fact]
    public async Task ResolveAsync_UnmatchedAndInvalidPathsDoNotProbeOrGrantFallback()
    {
        var resolver = new Mock<IFileSystemSemanticsResolver>(MockBehavior.Strict);
        var path = Path.GetFullPath(Path.Join(Path.GetTempPath(), "unconfigured", "Book"));
        var result = await LibraryRootBoundaryResolver.ResolveAsync(path, [], resolver.Object, default);
        Assert.Equal(LibraryRootBoundaryResolver.MatchState.Unmatched, result.State);
        Assert.Null(result.Resolution);
        result = await LibraryRootBoundaryResolver.ResolveAsync("relative/book", [], resolver.Object, default);
        Assert.Equal(LibraryRootBoundaryResolver.MatchState.InvalidPath, result.State);
        resolver.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task ResolveAsync_CancellationIsNotTranslatedToUnavailable()
    {
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => LibraryRootBoundaryResolver.ResolveAsync(
            Path.GetTempPath(), [], Mock.Of<IFileSystemSemanticsResolver>(), cancellation.Token));
    }
}
