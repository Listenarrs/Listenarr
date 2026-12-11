using System.Diagnostics;
using Listenarr.Infrastructure.Library.Moving;

namespace Listenarr.FakeProviders;

// Reuse the real move worker's existing durable publication boundary.
internal sealed class PlacementMoveCrashInjector(string configDirectory) : IMoveFaultInjector
{
    // Preserve normal production behavior when this test seam is registered.
    public bool AllowMarkerlessFileRename => true;

    public Task AfterPublishedAsync(Guid jobId, CancellationToken cancellationToken)
    {
        var marker = Path.Join(configDirectory, "e2e-move-crash");
        if (!File.Exists(marker))
            return Task.CompletedTask;
        File.Delete(marker);
        File.WriteAllText(Path.Join(configDirectory, "e2e-move-crash-observed"), jobId.ToString("D"));
        Process.GetCurrentProcess().Kill();
        Thread.Sleep(Timeout.Infinite);
        return Task.CompletedTask;
    }
}
