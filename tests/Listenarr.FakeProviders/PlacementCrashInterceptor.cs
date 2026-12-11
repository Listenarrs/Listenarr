using System.Data.Common;
using System.Diagnostics;
using Listenarr.Domain.Audiobooks;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Listenarr.FakeProviders;

// Test-host only. Terminate the real app at the transaction boundary, not
// through graceful cancellation or an exception that would dispose SQLite.
internal sealed class PlacementCrashInterceptor(string configDirectory) : DbTransactionInterceptor
{
    public override ValueTask<InterceptionResult> TransactionCommittingAsync(
        DbTransaction transaction, TransactionEventData eventData,
        InterceptionResult result, CancellationToken cancellationToken = default)
    {
        CrashIfArmed(eventData, "before");
        return ValueTask.FromResult(result);
    }

    public override Task TransactionCommittedAsync(
        DbTransaction transaction, TransactionEndEventData eventData,
        CancellationToken cancellationToken = default)
    {
        CrashIfArmed(eventData, "after");
        return Task.CompletedTask;
    }

    private void CrashIfArmed(TransactionEventData eventData, string phase)
    {
        var marker = Path.Join(configDirectory, "e2e-placement-crash");
        if (eventData.Context == null || !File.Exists(marker))
            return;
        var value = File.ReadAllText(marker).Split(':');
        if (value.Length != 2 || value[1] != phase || !int.TryParse(value[0], out var id))
            return;
        var book = eventData.Context.ChangeTracker.Entries<Audiobook>()
            .SingleOrDefault(entry => entry.Entity.Id == id);
        if (book == null || string.IsNullOrWhiteSpace(book.Entity.BasePath)
            || !eventData.Context.ChangeTracker.Entries<AudiobookFile>()
                .Any(entry => entry.Entity.AudiobookId == id))
            return;
        // Consume the marker so restarting the same database cannot crash again.
        File.Delete(marker);
        File.WriteAllText(Path.Join(configDirectory, "e2e-placement-crash-observed"), $"{id}:{phase}");
        Process.GetCurrentProcess().Kill();
        Thread.Sleep(Timeout.Infinite);
    }
}
