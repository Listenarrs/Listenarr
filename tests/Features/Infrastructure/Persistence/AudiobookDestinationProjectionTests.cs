using System.Data.Common;
using Listenarr.Infrastructure.Persistence.Repositories;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;

namespace Listenarr.Tests.Features.Infrastructure.Persistence;

[Trait("Name", "AudiobookDestinationProjectionTests")]
[Trait("Category", "Infrastructure")]
public sealed class AudiobookDestinationProjectionTests : BaseTests
{
    [Fact]
    public async Task GetDestinationPathReferencesAsync_UsesNarrowUntrackedQueryAndFreshTitleOrderedPaths()
    {
        await using var connection = new SqliteConnection("Data Source=:memory:");
        await connection.OpenAsync();
        var capture = new QueryCapture();
        var options = new DbContextOptionsBuilder<ListenArrDbContext>().UseSqlite(connection)
            .AddInterceptors(capture).Options;
        await using var db = new ListenArrDbContext(options);
        await db.Database.EnsureCreatedAsync();
        var last = new AudiobookBuilder().WithTitle("Zulu").WithBasePath("old-path").WithDescription("Large metadata").Build();
        var first = new AudiobookBuilder().WithTitle("Alpha").WithBasePath("first-path").Build();
        db.Audiobooks.AddRange(last, first);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        var repository = new AudiobookRepository(db);

        var paths = await repository.GetDestinationPathReferencesAsync();

        Assert.Equal(new[] { first.Id, last.Id }, paths.Select(path => path.AudiobookId));
        Assert.Empty(db.ChangeTracker.Entries());
        var selectedColumns = capture.Sql!.Split("FROM", StringSplitOptions.None)[0];
        Assert.DoesNotContain("Description", selectedColumns);
        Assert.DoesNotContain("Authors", selectedColumns);
        Assert.DoesNotContain("Title", selectedColumns);
        await db.Audiobooks.Where(book => book.Id == last.Id).ExecuteUpdateAsync(update => update.SetProperty(book => book.BasePath, "new-path"));
        Assert.Equal("new-path", (await repository.GetDestinationPathReferencesAsync()).Last().BasePath);
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => repository.GetDestinationPathReferencesAsync(cancellation.Token));
    }

    private sealed class QueryCapture : DbCommandInterceptor
    {
        public string? Sql { get; private set; }
        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Sql = command.CommandText;
            return ValueTask.FromResult(result);
        }
    }
}
