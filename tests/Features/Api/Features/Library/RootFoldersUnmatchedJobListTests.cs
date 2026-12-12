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
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
using System.Text.Json;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Api.Features.Library;

// The list of the scan jobs the server holds, as the controller answers it
[Trait("Name", "RootFoldersUnmatchedJobListTests")]
[Trait("Category", "Api")]
public sealed class RootFoldersUnmatchedJobListTests : BaseTests
{
    private const string QueuedFolder = "/library/queued";
    private const string RunningFolder = "/library/running";
    private const string DoneFolder = "/library/done";
    private const string FailedFolder = "/library/failed";

    [Fact]
    public async Task GetUnmatchedJobs_HeldJobs_AreListedNewestFirst_WithTheirFieldsAndNoServerId()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);
        var done = (await queue.EnqueueAsync(DoneFolder, Guid.NewGuid())).JobExternalId;
        queue.UpdateJob(ServerId(queue, done), UnmatchedScanStatus.Completed, [new UnmatchedFileResult(), new UnmatchedFileResult()]);
        var failed = (await queue.EnqueueAsync(FailedFolder, Guid.NewGuid())).JobExternalId;
        queue.UpdateJob(ServerId(queue, failed), UnmatchedScanStatus.Failed, error: "boom", errorReason: UnmatchedScanFailureReason.FolderChanged);
        var running = (await queue.EnqueueAsync(RunningFolder, Guid.NewGuid())).JobExternalId;
        queue.UpdateJob(ServerId(queue, running), UnmatchedScanStatus.Processing);
        var queued = (await queue.EnqueueAsync(QueuedFolder, Guid.NewGuid())).JobExternalId;

        var jobs = ListOf(CreateController(queue).GetUnmatchedJobs());

        Assert.Equal(
            [queued.ToString(), running.ToString(), failed.ToString(), done.ToString()],
            jobs.Select(job => job.GetProperty("jobExternalId").GetString()));
        var queuedJob = jobs[0];
        Assert.Equal(QueuedFolder, queuedJob.GetProperty("rootFolderPath").GetString());
        Assert.Equal(UnmatchedScanStatus.Queued, queuedJob.GetProperty("status").GetString());
        Assert.Equal(RunningFolder, queuedJob.GetProperty("blockedBy").GetProperty("rootFolderPath").GetString());
        Assert.True(queuedJob.TryGetProperty("enqueuedAt", out _));
        // What a job has not got is not in its answer, rather than null
        foreach (var absent in new[] { "completedAt", "expiresAt", "itemCount", "errorReason" })
            Assert.False(queuedJob.TryGetProperty(absent, out _), absent);
        Assert.False(jobs[1].TryGetProperty("blockedBy", out _));
        Assert.Equal(UnmatchedScanFailureReason.FolderChanged, jobs[2].GetProperty("errorReason").GetString());
        var doneJob = jobs[3];
        Assert.Equal(2, doneJob.GetProperty("itemCount").GetInt32());
        Assert.True(doneJob.TryGetProperty("completedAt", out _));
        Assert.True(doneJob.TryGetProperty("expiresAt", out _));
        // The job's own Id stays on the server
        Assert.All(jobs, job =>
        {
            Assert.False(job.TryGetProperty("id", out _));
            Assert.False(job.TryGetProperty("jobId", out _));
        });
    }

    [Fact]
    public void GetUnmatchedJobs_NothingHeld_IsAnEmptyList()
    {
        var queue = new UnmatchedScanQueueService(
            NullLogger<UnmatchedScanQueueService>.Instance,
            new Mock<IFileSystemSemanticsResolver>().Object);

        Assert.Empty(ListOf(CreateController(queue).GetUnmatchedJobs()));
    }

    private static Guid ServerId(UnmatchedScanQueueService queue, Guid jobExternalId)
    {
        Assert.True(queue.TryFindJob(jobExternalId, out var job));
        return job!.Id;
    }

    private static List<JsonElement> ListOf(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        return JsonSerializer.SerializeToElement(ok.Value).EnumerateArray().ToList();
    }

    // Only the queue is read: nothing else the controller holds is touched by the list
    private static RootFoldersControllerTestAdapter CreateController(IUnmatchedScanQueueService queue) =>
        new(
            Mock.Of<IRootFolderService>(MockBehavior.Strict),
            queue,
            Mock.Of<IAudiobookFileRepository>(MockBehavior.Strict),
            Mock.Of<IAudiobookRepository>(MockBehavior.Strict),
            Mock.Of<IFileSystem>(MockBehavior.Strict));
}
