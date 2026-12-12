using Listenarr.Application.Downloads.Contracts;
using Listenarr.Application.Downloads.Contracts.Repositories;
using Listenarr.Application.Downloads.Submission;
using Listenarr.Domain.Downloads;
using Listenarr.Infrastructure.Downloads.Monitoring;
using Listenarr.Infrastructure.Downloads.Processing;

namespace Listenarr.FakeProviders.Routes;

internal static class DownloadScenarioEndpoints
{
    public const string EnableVariable = "LISTENARR_E2E_QBITTORRENT";
    public const string MatrixEnableVariable = "LISTENARR_E2E_IMPORT_MATRIX";

    // This private, trackerless torrent carries no media and cannot contact peers.
    private const string Torrent = "d4:infod6:lengthi1e4:name9:probe.m4b12:piece lengthi16384e6:pieces20:000000000000000000007:privatei1eee";

    public static void MapMatrix(WebApplication app)
    {
        var routes = app.MapGroup("/api/v1/test/downloads");
        routes.MapPost("/matrix-reference/{client}", async (string client, IDownloadReferenceService references, CancellationToken ct) =>
        {
            var isTorrent = client is "qbittorrent" or "transmission" or "deluge";
            if (!isTorrent && client is not ("sabnzbd" or "nzbget"))
                return Results.BadRequest();
            // Fixed fixture names only; no user-supplied path or external URL.
            var locator = isTorrent
                ? new DownloadSourceLocator(DownloadSourceLocatorKind.TorrentBytes,
                    Convert.ToBase64String(await File.ReadAllBytesAsync("/e2e/matrix/bundle.torrent", ct)), "bundle.torrent")
                : new DownloadSourceLocator(DownloadSourceLocatorKind.NzbUrl, $"http://127.0.0.1:18080/{client}.nzb", $"{client}.nzb");
            var source = new DownloadSourceDescriptor(null, null,
                isTorrent ? DownloadProtocol.Torrent : DownloadProtocol.Usenet, [locator]);
            var candidate = new TrustedDownloadCandidate($"matrix-{client}", $"Matrix {client}", "", "",
                "E2E fixture", null, null, 524288, null, source);
            return Results.Ok(new { downloadReference = references.Create(candidate) });
        });
        routes.MapGet("/{id}/jobs", async (string id, IDownloadProcessingJobService jobs) =>
        {
            var rows = await jobs.GetJobsForDownloadAsync(id);
            return Results.Ok(rows.Select(job => new
            {
                job.Id,
                Status = job.Status.ToString(),
                FilesImported = job.HasCheckpoint("FilesImported"),
                ClientMarkedImported = job.HasCheckpoint("ClientMarkedImported"),
                job.RetryCount,
                job.ErrorMessage
            }));
        });
    }

    public static void Map(WebApplication app)
    {
        var routes = app.MapGroup("/api/v1/test/downloads");
        // Fixed paths in the isolated E2E filesystem; never included in the production host.
        routes.MapGet("/media", () => Results.File("/e2e/deluge-source.wav", "audio/wav", enableRangeProcessing: true));
        routes.MapPost("/media-reference", async (IDownloadReferenceService references, CancellationToken ct) =>
        {
            var bytes = await File.ReadAllBytesAsync("/e2e/deluge-fixture.torrent", ct);
            var source = new DownloadSourceDescriptor(null, null, DownloadProtocol.Torrent,
                [new DownloadSourceLocator(DownloadSourceLocatorKind.TorrentBytes,
                    Convert.ToBase64String(bytes), "deluge-fixture.torrent")]);
            var candidate = new TrustedDownloadCandidate("e2e-deluge", "Deluge E2E WAV", "", "",
                "E2E fixture", null, null, 262144, null, source);
            return Results.Ok(new { downloadReference = references.Create(candidate) });
        });
        routes.MapPost("/reference", (IDownloadReferenceService references) =>
        {
            var source = new DownloadSourceDescriptor(null, null, DownloadProtocol.Torrent,
                [new DownloadSourceLocator(DownloadSourceLocatorKind.TorrentBytes,
                    Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(Torrent)), "probe.torrent")]);
            var candidate = new TrustedDownloadCandidate("e2e-probe", "Download E2E probe", "", "",
                "E2E fixture", null, null, 1, null, source);
            return Results.Ok(new { downloadReference = references.Create(candidate) });
        });

        // This host deliberately disables download workers. Drive their real processors
        // deterministically without enabling unrelated background work in the shared suite.
        routes.MapPost("/process", async (IServiceProvider services, CancellationToken ct) =>
        {
            await ActivatorUtilities.CreateInstance<DownloadMonitorProcessor>(services).RunCycleAsync(ct);
            using var importer = ActivatorUtilities.CreateInstance<DownloadProcessingJobProcessor>(services);
            await importer.ProcessQueueAsync(ct);
            return Results.NoContent();
        });

        routes.MapPost("/{id}/reconcile", async (string id, IDownloadRepository downloads,
            IServiceProvider services, CancellationToken ct) =>
        {
            var download = await downloads.GetByIdAsync(id);
            if (download == null) return Results.NotFound();

            // Age only the fixture row and use a fresh processor so the test does not wait
            // for either the grace period or the next scheduled sweep.
            download.StartedAt = DateTime.UtcNow.AddMinutes(-6);
            await downloads.UpdateAsync(download);
            await ActivatorUtilities.CreateInstance<DownloadMonitorProcessor>(services).RunCycleAsync(ct);
            return Results.NoContent();
        });
    }
}
