using System.Text.Json.Nodes;

using Xunit;

namespace Listenarr.BackendIntegrationTests;

/// <summary>
/// The scan jobs the server holds, listed for a browser that did not start them.
/// </summary>
[Trait("Name", "UnmatchedScanJobListTests")]
[Trait("Category", "BackendIntegration")]
public sealed class UnmatchedScanJobListTests : BackendIntegrationTests
{
    // Held whatever the scan has reached when the list is asked: it may already have ended on a small folder
    private static readonly string[] HeldStatuses = ["Queued", "Processing", "Completed", "Failed"];

    [Fact]
    public async Task GetUnmatchedJobs_AfterAStart_ListsThatScanOfItsFolder_ByItsJobExternalId()
    {
        var importRoot = await Host.GetRootFolderAsync(BackendIntegrationHost.ImportRootName);
        var jobExternalId = Guid.NewGuid().ToString();
        await Host.SendJsonAsync(
            HttpMethod.Post,
            $"/api/v1/rootfolders/{(int)importRoot["id"]!}/scan-unmatched",
            new JsonObject { ["jobExternalId"] = jobExternalId });

        // Its own route: not the status of a job named "unmatched-jobs"
        var jobs = (await Host.GetJsonAsync("/api/v1/rootfolders/unmatched-jobs")).AsArray();

        var listed = Assert.Single(jobs, job => (string?)job?["jobExternalId"] == jobExternalId)!;
        Assert.Equal((string?)importRoot["path"], (string?)listed["rootFolderPath"]);
        Assert.Contains((string?)listed["status"], HeldStatuses);
        Assert.NotNull(listed["enqueuedAt"]);
        // The job's own Id stays on the server
        Assert.Null(listed["id"]);
        Assert.Null(listed["jobId"]);
    }
}
