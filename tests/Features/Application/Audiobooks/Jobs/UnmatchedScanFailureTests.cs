using Listenarr.Tests.Common;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Application.Audiobooks.Jobs
{
    [Trait("Area", "Jobs")]
    [Trait("Name", "UnmatchedScanFailureTests")]
    [Trait("Category", "Application")]
    public sealed class UnmatchedScanFailureTests : BaseTests
    {
        public static TheoryData<Exception, string> Failures() => new()
        {
            {
                new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderChanged,
                    "The unmatched scan root changed during enumeration."),
                "folder-changed"
            },
            {
                new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderUnavailable,
                    "The unmatched scan root became unavailable during enumeration."),
                "folder-unavailable"
            },
            {
                new UnmatchedScanFailureException(
                    UnmatchedScanFailureReason.FolderInaccessible,
                    "The unmatched scan root could not be authorized safely."),
                "folder-inaccessible"
            },
            { new UnauthorizedAccessException("/private/library"), "folder-inaccessible" },
            { new DirectoryNotFoundException("/private/library"), "folder-inaccessible" },
            { new IOException("/private/library: input/output error"), "folder-unavailable" },
            { new InvalidOperationException("worker secret"), "scan-failed" },
            { new OperationCanceledException(), "scan-failed" },
        };

        [Theory]
        [MemberData(nameof(Failures))]
        public void ReasonOf_GivesThePublicReasonOfAFailure(Exception failure, string expected)
        {
            Assert.Equal(expected, UnmatchedScanFailure.ReasonOf(failure));
        }

        [Fact]
        public async Task UpdateJob_Failed_KeepsTheReasonWithTheJob()
        {
            var queue = new UnmatchedScanQueueService(
                NullLogger<UnmatchedScanQueueService>.Instance,
                new Mock<IFileSystemSemanticsResolver>().Object);
            var jobId = await queue.EnqueueAsync("/library/import");

            queue.UpdateJob(
                jobId,
                "Failed",
                error: "The unmatched scan root changed during enumeration.",
                errorReason: UnmatchedScanFailureReason.FolderChanged);

            Assert.True(queue.TryGetJob(jobId, out var job));
            Assert.Equal("folder-changed", job!.ErrorReason);
        }
    }
}
