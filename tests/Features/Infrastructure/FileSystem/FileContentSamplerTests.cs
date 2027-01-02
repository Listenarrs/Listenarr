using System.Security.Cryptography;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.FileSystem;

[Trait("Name", "FileContentSamplerTests")]
[Trait("Category", "Infrastructure")]
public sealed class FileContentSamplerTests : BaseTests
{
    private const int SampleSize = 64 * 1024;

    private static readonly DateTime WriteTime = new(2024, 5, 1, 12, 0, 0, DateTimeKind.Utc);

    public static TheoryData<int, int[]> SampledOffsets => new()
    {
        { 0, [] },
        { 100_000, [0, SampleSize] },
        { 5 * SampleSize, [0, SampleSize, 2 * SampleSize, 3 * SampleSize, 4 * SampleSize] },
        { 1024 * 1024, [0, 256 * 1024, 512 * 1024, 768 * 1024, 960 * 1024] }
    };

    [Theory]
    [MemberData(nameof(SampledOffsets))]
    public async Task SampleAsync_DigestsTheLengthAndTheSamples(int length, int[] offsets)
    {
        // Given
        var content = Enumerable.Range(0, length).Select(index => (byte)(index * 31 % 251)).ToArray();
        var path = await WriteAsync(content);

        // When
        var sample = await new FileContentSampler(new LocalFileSystem()).SampleAsync(path);

        // Then
        byte[] digested = [.. BitConverter.GetBytes((long)length), .. offsets.SelectMany(offset => content.Skip(offset).Take(SampleSize))];
        Assert.Equal(new FileContentSample(length, WriteTime, Convert.ToHexString(SHA256.HashData(digested))), sample);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task SampleAsync_FileChangesWhileItIsRead_ReturnsNull(bool changesLength)
    {
        // Given
        var path = await WriteAsync([1, 2, 3]);
        var local = new LocalFileSystem();
        var disk = new Mock<IFileSystem>();
        disk.Setup(f => f.GetFileLength(path)).Returns(() => local.GetFileLength(path));
        disk.Setup(f => f.GetLastWriteTimeUtc(path)).Returns(() => local.GetLastWriteTimeUtc(path));
        disk.Setup(f => f.OpenSharedRead(path)).Returns(() =>
        {
            File.WriteAllBytes(path, changesLength ? [1, 2, 3, 4] : [1, 2, 3]);
            File.SetLastWriteTimeUtc(path, changesLength ? WriteTime : WriteTime.AddMinutes(1));
            return local.OpenSharedRead(path);
        });

        // When
        var sample = await new FileContentSampler(disk.Object).SampleAsync(path);

        // Then
        Assert.Null(sample);
    }

    [FileLinkFact]
    public async Task SampleAsync_SymbolicLink_ReturnsNull()
    {
        // Given
        var target = await WriteAsync([1, 2, 3]);
        var link = target + ".link";
        File.CreateSymbolicLink(link, target);

        // When
        var sample = await new FileContentSampler(new LocalFileSystem()).SampleAsync(link);

        // Then
        Assert.Null(sample);
    }

    private async Task<string> WriteAsync(byte[] content)
    {
        var path = Path.Join(FileService.GetTempDirectory("content-sampler"), "book.m4b");
        await File.WriteAllBytesAsync(path, content);
        File.SetLastWriteTimeUtc(path, WriteTime);
        return path;
    }
}
