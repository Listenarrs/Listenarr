using System.Globalization;
using System.Text.Json;
using System.Runtime.Versioning;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Metadata.Parsing;

public partial class PathMetadataParserTests
{
    [LinuxFact]
    [SupportedOSPlatform("linux")]
    public async Task FailedProbe_DoesNotCreditPartialDurationOutput()
    {
        var probe = await WriteProbeAsync("#!/bin/sh\nprintf '%s' '{\"format\":{\"duration\":\"120\"}}'\nexit 1\n");
        try
        {
            var parsed = await PathMetadataParser.ReadEmbeddedTagsAsync("book.mp3", probe);
            Assert.Null(parsed.DurationSeconds);
        }
        finally
        {
            DeleteProbe(probe);
        }
    }

    [LinuxFact]
    [SupportedOSPlatform("linux")]
    public async Task CanceledProbe_TerminatesItsOwnedProcess()
    {
        var probe = await WriteProbeAsync("#!/bin/sh\necho $$ > \"$0.pid\"\nexec sleep 30\n");
        using var cancellation = new CancellationTokenSource();
        var reading = PathMetadataParser.ReadEmbeddedTagsAsync("book.mp3", probe, cancellation.Token);
        try
        {
            var timeout = CoverageInstrumentation.TimeLimitMilliseconds(typeof(PathMetadataParser), 5000);
            var deadline = DateTime.UtcNow.AddMilliseconds(timeout);
            while (!File.Exists(probe + ".pid") && DateTime.UtcNow < deadline)
            {
                await Task.Delay(10);
            }
            Assert.True(File.Exists(probe + ".pid"));
            var pid = int.Parse(await File.ReadAllTextAsync(probe + ".pid"), CultureInfo.InvariantCulture);
            using var process = System.Diagnostics.Process.GetProcessById(pid);
            await cancellation.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => reading);
            using var exited = new CancellationTokenSource(TimeSpan.FromMilliseconds(timeout));
            await process.WaitForExitAsync(exited.Token);
            Assert.True(process.HasExited);
        }
        finally
        {
            await cancellation.CancelAsync();
            try
            {
                await reading;
            }
            catch (OperationCanceledException)
            {
                // Cleanup observes the cancellation requested above, including when an earlier assertion failed.
                Assert.True(cancellation.IsCancellationRequested);
            }
            DeleteProbe(probe);
        }
    }

    [SupportedOSPlatform("linux")]
    private static async Task<string> WriteProbeAsync(string script)
    {
        var directory = Path.Join(Path.GetTempPath(), "listenarr-duration-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        var path = Path.Join(directory, "ffprobe");
        await File.WriteAllTextAsync(path, script);
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private static void DeleteProbe(string path)
    {
        File.Delete(path);
        File.Delete(path + ".pid");
        Directory.Delete(Path.GetDirectoryName(path)!);
    }

    [Fact]
    public void Duration_IsReadWithoutTags_UsingInvariantUnits()
    {
        var previous = CultureInfo.CurrentCulture;
        try
        {
            CultureInfo.CurrentCulture = CultureInfo.GetCultureInfo("fr-FR");
            using var document = JsonDocument.Parse("""{"format":{"duration":"1234.5"}}""");
            Assert.Equal(1234.5, PathMetadataParser.ParseEmbeddedTagsFromFfprobeJson(document.RootElement).DurationSeconds);
        }
        finally
        {
            CultureInfo.CurrentCulture = previous;
        }
    }

    [Theory]
    [InlineData("N/A")]
    [InlineData("NaN")]
    [InlineData("Infinity")]
    [InlineData("1e999")]
    [InlineData("12,5")]
    [InlineData("0")]
    [InlineData("-1")]
    public void InvalidDuration_RemainsUnknown_WithoutLosingTags(string duration)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(new
        {
            format = new { duration, tags = new { album = "A Book" } }
        }));
        var parsed = PathMetadataParser.ParseEmbeddedTagsFromFfprobeJson(document.RootElement);
        Assert.Null(parsed.DurationSeconds);
        Assert.Equal("A Book", parsed.Title);
    }
}
