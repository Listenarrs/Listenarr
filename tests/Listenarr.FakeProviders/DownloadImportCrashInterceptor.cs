using System.Diagnostics;
using Listenarr.Domain.Downloads;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Listenarr.FakeProviders;

// Isolated test host only. Interrupt the real job persistence boundary, without
// replacing the import service, repository, or filesystem operations.
internal sealed class DownloadImportCrashInterceptor(string configDirectory) : SaveChangesInterceptor
{
    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(
        DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
    {
        CrashIfArmed(eventData, "before");
        return ValueTask.FromResult(result);
    }

    public override ValueTask<int> SavedChangesAsync(
        SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        CrashIfArmed(eventData, "after");
        return ValueTask.FromResult(result);
    }

    private void CrashIfArmed(DbContextEventData eventData, string phase)
    {
        var marker = Path.Join(configDirectory, "e2e-import-crash");
        if (eventData.Context == null || !File.Exists(marker))
            return;
        var target = File.ReadAllText(marker).Split(':');
        if (target.Length != 2 || target[1] != phase)
            return;
        var job = eventData.Context.ChangeTracker.Entries<DownloadProcessingJob>()
            .Select(entry => entry.Entity)
            .SingleOrDefault(job => job.DownloadId == target[0]
                && job.Status == ProcessingJobStatus.Processing
                && job.HasCheckpoint("FilesImported")
                && !job.HasCheckpoint("ClientMarkedImported"));
        if (job == null)
            return;
        File.Delete(marker);
        File.WriteAllText(Path.Join(configDirectory, "e2e-import-crash-observed"), $"{job.Id}:{phase}");
        Process.GetCurrentProcess().Kill();
        Thread.Sleep(Timeout.Infinite);
    }
}
