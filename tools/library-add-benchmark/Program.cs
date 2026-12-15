using System.Diagnostics;
using System.Text.Json;
using Listenarr.Application.Audiobooks.Contracts;
using Listenarr.Application.Common;
using Listenarr.Application.Common.Contracts;
using Listenarr.Domain.Audiobooks;
using Listenarr.Infrastructure.Persistence;
using Listenarr.Infrastructure.Persistence.Repositories;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;

var label = args.FirstOrDefault() ?? "candidate";
var allSamples = new List<object>();
using var sql = new SqlCapture();
foreach (var count in new[] { 100, 1000, 10000 })
{
    var fixture = new AddFixture();
    try { allSamples.AddRange(await fixture.MeasureAsync(count, sql)); }
    finally { await fixture.DisposeAsync(); }
}
Console.WriteLine("BENCHMARK_JSON " + JsonSerializer.Serialize(new
{
    label,
    runtime = Environment.Version.ToString(),
    os = Environment.OSVersion.ToString(),
    scope = "public add service; SQLite; real guard, repositories, commit store and mutation coordinator; test composition; no external enrichment; warm uncontended operations",
    samples = allSamples
}));

sealed class AddFixture : BaseTests
{
    public async Task<List<object>> MeasureAsync(int count, SqlCapture sql)
    {
        var timing = new TimedCoordinator();
        await InitWithSqliteDatabaseAsync(builder => builder
            .WithSingleton<IFilesystemMutationCoordinator>(timing)
            .WithScoped<ILibraryAddCommitStore>(provider => new EfLibraryAddCommitStore(provider.GetRequiredService<ListenArrDbContext>())));
        var root = FileService.GetTempDirectory("benchmark-library");
        var configuredRoot = await AddAuthorizedRootAsync(root);
        configuredRoot.IsDefault = true;
        await _rootFolderRepository.UpdateAsync(configuredRoot);
        await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
            .WithOutputPath(root).WithFolderNamingPattern("{Title}").WithFileNamingPattern("{Title}").Build());
        var profile = new QualityProfileBuilder().WithName("Benchmark").Build();
        profile.IsDefault = true;
        await _qualityProfileRepository.AddAsync(profile);
        var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
        await using (var db = await factory.CreateDbContextAsync())
        {
            db.Audiobooks.AddRange(Enumerable.Range(1, count).Select(index => new Audiobook
            {
                Title = $"Book {index:D6}",
                BasePath = Path.Join(root, index.ToString()),
                Description = new string('x', 4096),
                Authors = ["Author A", "Author B"],
                Narrators = ["Narrator A", "Narrator B"],
                Genres = ["Fiction"],
                Tags = ["Benchmark"]
            }));
            db.Audiobooks.Add(new Audiobook { Title = "Existing owner", BasePath = Path.Join(root, "existing"), Authors = [] });
            await db.SaveChangesAsync();
        }
        var results = new List<object>();
        foreach (var mode in new[] { "explicit", "generated-root", "generated-default", "retry", "conflict" })
        {
            for (var round = -3; round < 30; round++)
            {
                using var scope = _provider.CreateScope();
                var title = mode == "retry" ? "Existing owner" : $"Candidate-{mode}-{round}";
                var request = new LibraryAddOperationRequest
                {
                    Metadata = new AudibleBookMetadata { Title = title },
                    Monitored = false,
                    DestinationPath = mode is "retry" or "conflict" ? Path.Join(root, "existing")
                        : mode == "explicit" ? Path.Join(root, title) : null,
                    DestinationRoot = mode == "generated-root" ? root : null
                };
                timing.HoldMilliseconds = null;
                timing.WaitMilliseconds = null;
                sql.Commands.Clear();
                sql.Enabled = true;
                var before = GC.GetTotalAllocatedBytes(true);
                var started = Stopwatch.GetTimestamp();
                var result = await scope.ServiceProvider.GetRequiredService<ILibraryAddService>().AddToLibraryAsync(request);
                var elapsed = Stopwatch.GetElapsedTime(started).TotalMilliseconds;
                var allocated = GC.GetTotalAllocatedBytes(true) - before;
                sql.Enabled = false;
                var expected = mode == "retry" ? result.AlreadyExists : mode == "conflict" ? result.ValidationFailed : result.Added;
                if (!expected) throw new InvalidOperationException($"Unexpected {mode} outcome: {result.Message}");
                if (round >= 0) results.Add(new
                {
                    count,
                    mode,
                    round,
                    milliseconds = elapsed,
                    allocatedBytes = allocated,
                    lockHoldMilliseconds = timing.HoldMilliseconds,
                    lockWaitMilliseconds = timing.WaitMilliseconds,
                    sqlCommands = sql.Commands.Count,
                    rootReads = sql.Commands.Count(command => command.StartsWith("SELECT") && command.Contains("FROM \"RootFolders\"")),
                    fullCatalogReads = sql.Commands.Count(command => command.StartsWith("SELECT") && command.Contains("FROM \"Audiobooks\"") && command.Contains("Description") && !command.Contains("WHERE")),
                    sql = sql.Commands.ToArray()
                });
                if (result.Added)
                {
                    await using var cleanup = await factory.CreateDbContextAsync();
                    await cleanup.History.Where(item => item.AudiobookId == result.Audiobook!.Id).ExecuteDeleteAsync();
                    await cleanup.Audiobooks.Where(item => item.Id == result.Audiobook!.Id).ExecuteDeleteAsync();
                }
            }
        }
        return results;
    }
}

sealed class TimedCoordinator : IFilesystemMutationCoordinator, IDisposable
{
    private readonly FilesystemMutationCoordinator inner = new();
    public double? HoldMilliseconds { get; set; }
    public double? WaitMilliseconds { get; set; }
    public Task ExecuteExclusiveAsync(Func<CancellationToken, Task> operation, CancellationToken ct = default) =>
        ExecuteExclusiveAsync<object?>(async token => { await operation(token); return null; }, ct);
    public Task<T> ExecuteExclusiveAsync<T>(Func<CancellationToken, Task<T>> operation, CancellationToken ct = default)
    {
        var waiting = Stopwatch.GetTimestamp();
        return inner.ExecuteExclusiveAsync(async token =>
        {
            WaitMilliseconds = Stopwatch.GetElapsedTime(waiting).TotalMilliseconds;
            var held = Stopwatch.GetTimestamp();
            try { return await operation(token); }
            finally { HoldMilliseconds = Stopwatch.GetElapsedTime(held).TotalMilliseconds; }
        }, ct);
    }
    public void Dispose() => inner.Dispose();
}

sealed class SqlCapture : IObserver<DiagnosticListener>, IObserver<KeyValuePair<string, object?>>, IDisposable
{
    private readonly List<IDisposable> subscriptions = [];
    public bool Enabled { get; set; }
    public List<string> Commands { get; } = [];
    public SqlCapture() => subscriptions.Add(DiagnosticListener.AllListeners.Subscribe(this));
    public void OnNext(DiagnosticListener listener)
    {
        if (listener.Name == "Microsoft.EntityFrameworkCore") subscriptions.Add(listener.Subscribe(this));
    }
    public void OnNext(KeyValuePair<string, object?> entry)
    {
        if (Enabled && entry.Key == "Microsoft.EntityFrameworkCore.Database.Command.CommandExecuted"
            && entry.Value is CommandExecutedEventData data) Commands.Add(data.Command.CommandText);
    }
    public void OnCompleted() { }
    public void OnError(Exception error) { }
    public void Dispose() { foreach (var subscription in subscriptions) subscription.Dispose(); }
}
