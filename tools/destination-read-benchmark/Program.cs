using System.Data.Common;
using System.Diagnostics;
using System.Text.Json;
using Listenarr.Domain.Audiobooks;
using Listenarr.Infrastructure.Persistence;
using Listenarr.Infrastructure.Persistence.Repositories;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

// Measures the specific repository read replaced by PR #579's optimization.
// It does not model end-to-end add latency, filesystem probes, or lock hold time.
var samples = new List<object>();
foreach (var count in new[] { 100, 1000, 10000 })
{
    await using var connection = new SqliteConnection("Data Source=:memory:");
    await connection.OpenAsync();
    var commands = new CommandCounter();
    var options = new DbContextOptionsBuilder<ListenArrDbContext>().UseSqlite(connection)
        .AddInterceptors(commands).Options;
    await using var db = new ListenArrDbContext(options);
    await db.Database.EnsureCreatedAsync();
    db.Audiobooks.AddRange(Enumerable.Range(1, count).Select(index => new Audiobook
    {
        Title = $"Book {index:D6}",
        BasePath = Path.Join(Path.GetTempPath(), "benchmark-library", index.ToString()),
        Description = new string('x', 4096),
        Authors = ["Author A", "Author B"],
        Narrators = ["Narrator A", "Narrator B"],
        Isbn = ["9780000000000"],
        Genres = ["Fiction"],
        Tags = ["Long metadata"],
        Asin = $"B{index:D9}"
    }));
    await db.SaveChangesAsync();
    db.ChangeTracker.Clear();
    var repository = new AudiobookRepository(db);
    for (var round = -3; round < 30; round++)
    {
        foreach (var projection in round % 2 == 0 ? new[] { false, true } : new[] { true, false })
        {
            commands.Count = 0;
            var allocated = GC.GetTotalAllocatedBytes(true);
            var collections = Enumerable.Range(0, 3).Select(GC.CollectionCount).ToArray();
            var started = Stopwatch.GetTimestamp();
            int rows;
            if (projection) rows = (await repository.GetDestinationPathReferencesAsync()).Count;
            else rows = (await repository.GetAllAsync()).Count;
            var elapsed = Stopwatch.GetElapsedTime(started).TotalMilliseconds;
            var bytes = GC.GetTotalAllocatedBytes(true) - allocated;
            if (rows != count) throw new InvalidOperationException("Unexpected materialized row count.");
            if (round >= 0) samples.Add(new
            {
                count,
                round,
                mode = projection ? "projection" : "full-catalog",
                milliseconds = elapsed,
                allocatedBytes = bytes,
                sqlCommands = commands.Count,
                gcCollections = Enumerable.Range(0, 3).Select(generation => GC.CollectionCount(generation) - collections[generation]).ToArray(),
                sql = commands.LastSql
            });
        }
    }
}
Console.WriteLine(JsonSerializer.Serialize(new
{
    runtime = Environment.Version.ToString(),
    os = Environment.OSVersion.ToString(),
    cache = "warm in-memory SQLite; three warmups; alternating order",
    scope = "candidate retrieval only; no full-add or lock-duration claim",
    samples
}, new JsonSerializerOptions { WriteIndented = true }));

sealed class CommandCounter : DbCommandInterceptor
{
    public int Count { get; set; }
    public string? LastSql { get; private set; }
    public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
        CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
    {
        Count++;
        LastSql = command.CommandText;
        return ValueTask.FromResult(result);
    }
}
