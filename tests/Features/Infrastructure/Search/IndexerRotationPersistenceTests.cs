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

using Listenarr.Infrastructure.Persistence.Repositories;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Listenarr.Tests.Features.Infrastructure.Search;

[Trait("Name", "IndexerRotationPersistenceTests")]
[Trait("Category", "Infrastructure")]
public class IndexerRotationPersistenceTests : BaseTests
{
    [Fact]
    public async Task UpgradeEnablesRotationWithoutLosingOtherSettingsAndPersistsOptOut()
    {
        await using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        await using var context = new ListenArrDbContext(new DbContextOptionsBuilder<ListenArrDbContext>()
            .UseSqlite(connection).Options);
        var migrator = context.GetService<IMigrator>();
        await migrator.MigrateAsync();
        context.ApplicationSettings.Add(new ApplicationSettings
        {
            EnableIndexerDomainRotation = false,
            AutomaticSearchIntervalHours = 11,
            Version = 12
        });
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        Assert.False((await context.ApplicationSettings.AsNoTracking().SingleAsync()).EnableIndexerDomainRotation);

        await migrator.MigrateAsync("20261210142131_AddMovePlacementCoordinates");
        await migrator.MigrateAsync();
        var upgraded = await context.ApplicationSettings.SingleAsync();
        Assert.True(upgraded.EnableIndexerDomainRotation);
        Assert.Null(upgraded.IndexerMirrorOverridesJson);
        Assert.Equal(11, upgraded.AutomaticSearchIntervalHours);
        Assert.Equal(12, upgraded.Version);

        upgraded.EnableIndexerDomainRotation = false;
        upgraded.IndexerMirrorOverridesJson = "{}";
        await context.SaveChangesAsync();
        context.ChangeTracker.Clear();
        var saved = await context.ApplicationSettings.SingleAsync();
        Assert.False(saved.EnableIndexerDomainRotation);
        Assert.Equal("{}", saved.IndexerMirrorOverridesJson);
    }

    [Theory]
    [InlineData("none", true)]
    [InlineData("url", false)]
    [InlineData("implementation", false)]
    [InlineData("credential", false)]
    [InlineData("settings", false)]
    [InlineData("disable", false)]
    [InlineData("policy", false)]
    [InlineData("version", false)]
    [InlineData("delete", false)]
    public async Task SingleSqlUpdatePreservesConcurrentEdits(string edit, bool success)
    {
        await using var connection = new SqliteConnection("DataSource=:memory:");
        await connection.OpenAsync();
        await using var context = new ListenArrDbContext(new DbContextOptionsBuilder<ListenArrDbContext>()
            .UseSqlite(connection).Options);
        await context.Database.EnsureCreatedAsync();
        var policy = new ApplicationSettings { Version = 4 };
        var row = new IndexerBuilder().WithName("local").WithImplementation("AudioBookBay")
            .WithUrl("https://old.example/").Build();
        row.LastTestedAt = DateTime.UtcNow;
        row.LastTestSuccessful = false;
        row.LastTestError = "old result";
        context.AddRange(row, policy);
        await context.SaveChangesAsync();
        var snapshot = await context.Indexers.AsNoTracking().SingleAsync();
        row.Priority = 12;
        switch (edit)
        {
            case "url": row.Url = "https://user.example/"; break;
            case "implementation": row.Implementation = "Other"; break;
            case "credential": row.ApiKey = "example"; break;
            case "settings": row.AdditionalSettings = "{\"custom\":true}"; break;
            case "disable": row.IsEnabled = false; break;
            case "policy": policy.EnableIndexerDomainRotation = false; break;
            case "version": policy.Version++; break;
            case "delete": context.Remove(row); break;
        }
        await context.SaveChangesAsync();

        var writer = new EfIndexerRotationWriter(context, TimeProvider.System);
        var changed = await writer.TryRotateAsync(snapshot, 4, "https://new.example/", CancellationToken.None);

        Assert.Equal(success, changed);
        Assert.False(await writer.TryRotateAsync(snapshot, 4, "https://other.example/", CancellationToken.None));
        var actual = await context.Indexers.AsNoTracking().SingleOrDefaultAsync();
        if (edit == "delete")
        {
            Assert.Null(actual);
        }
        else
        {
            Assert.NotNull(actual);
            Assert.Equal(success ? "https://new.example/" : row.Url, actual.Url);
            Assert.Equal(row.Priority, actual.Priority);
            Assert.Equal(row.ApiKey, actual.ApiKey);
            Assert.Equal(row.AdditionalSettings, actual.AdditionalSettings);
            Assert.Equal(row.IsEnabled, actual.IsEnabled);
            Assert.Equal(success ? null : row.LastTestedAt, actual.LastTestedAt);
            Assert.Equal(success ? null : row.LastTestSuccessful, actual.LastTestSuccessful);
            Assert.Equal(success ? null : row.LastTestError, actual.LastTestError);
        }
    }
}
