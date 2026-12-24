using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Common;

[Trait("Name", "AudiobookDestinationPlannerTests")]
[Trait("Category", "Application")]
public sealed class AudiobookDestinationPlannerTests : BaseTests
{
    private delegate bool ValidateTarget(
        string target, IEnumerable<string?> roots, out string normalized, out string reason);

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ResolveAsync_RootInAnotherLetterCase_OnStorageThatConfirmsOneDirectory_IsARootSelection(
        bool alsoSentAsDestinationRoot)
    {
        var root = Path.GetFullPath(Path.Join(Path.GetTempPath(), "planner-library"));
        var alias = Path.Join(Path.GetDirectoryName(root)!, "PLANNER-LIBRARY");

        var plan = await ResolveAsync(root, alias, alsoSentAsDestinationRoot ? alias : null,
            FileSystemCaseSensitivity.Insensitive);

        Assert.Null(plan.ErrorCode);
        Assert.Equal(Path.Join(root, "Rooted Author"), plan.BasePath);
        Assert.Equal(root, plan.SelectedRoot);
    }

    [Fact]
    public async Task ResolveAsync_RootInAnotherLetterCase_OnCaseSensitiveStorage_IsADifferentPath()
    {
        var root = Path.GetFullPath(Path.Join(Path.GetTempPath(), "planner-library"));
        var alias = Path.Join(Path.GetDirectoryName(root)!, "PLANNER-LIBRARY");

        var plan = await ResolveAsync(root, alias, null, FileSystemCaseSensitivity.Sensitive);

        Assert.Equal("destination_path_outside_roots", plan.ErrorCode);
        Assert.Null(plan.BasePath);
    }

    [Fact]
    public async Task ResolveAsync_GeneratedFolderIsARootInAnotherLetterCase_IsRefused()
    {
        var root = Path.GetFullPath(Path.Join(Path.GetTempPath(), "planner-library"));
        var nested = Path.Join(root, "rooted author");

        var plan = await ResolveAsync(root, null, root, FileSystemCaseSensitivity.Insensitive, nested);

        Assert.Equal("destination_path_invalid", plan.ErrorCode);
        Assert.Null(plan.BasePath);
    }

    // The filesystem double answers containment the way the given storage would:
    // an insensitive one confirms that two letter cases are one directory.
    private static async Task<AudiobookDestinationPlanner.Plan> ResolveAsync(
        string root, string? destinationPath, string? destinationRoot,
        FileSystemCaseSensitivity storage, string? secondRoot = null)
    {
        var semantics = new FileSystemPathSemantics(FileSystemPathSemantics.CurrentHostDefault.Syntax, storage);
        var fileSystem = new Mock<IFileSystem>(MockBehavior.Strict);
        fileSystem.Setup(system => system.TryValidateMutationTarget(
                It.IsAny<string>(), It.IsAny<IEnumerable<string?>>(),
                out It.Ref<string>.IsAny, out It.Ref<string>.IsAny))
            .Returns(new ValidateTarget((string target, IEnumerable<string?> allowed, out string normalized, out string reason) =>
            {
                normalized = target;
                reason = string.Empty;
                return allowed.Any(allowedRoot => FileSystemPathIdentity.IsSameOrInside(target, allowedRoot!, semantics));
            }));
        var configured = new List<RootFolder> { new() { Id = 1, Path = root, IsDefault = true } };
        if (secondRoot != null)
            configured.Add(new RootFolder { Id = 2, Path = secondRoot });
        var roots = new Mock<IRootFolderService>(MockBehavior.Strict);
        roots.Setup(service => service.GetDefaultAsync()).ReturnsAsync(configured[0]);
        var configuration = new Mock<IConfigurationService>(MockBehavior.Strict);
        configuration.Setup(service => service.GetApplicationSettingsAsync())
            .ReturnsAsync(new ApplicationSettings { FolderNamingPattern = "{Author}", FileNamingPattern = "{Title}" });
        var naming = new Mock<IFileNamingService>(MockBehavior.Strict);
        naming.Setup(service => service.ApplyNamingPattern(
                "{Author}", It.IsAny<Dictionary<string, object>>(), false))
            .Returns("Rooted Author");

        return await AudiobookDestinationPlanner.ResolveAsync(
            new Audiobook { Title = "Root Selection Probe" }, destinationPath, destinationRoot,
            configured, roots.Object, configuration.Object, fileSystem.Object, naming.Object);
    }
}
