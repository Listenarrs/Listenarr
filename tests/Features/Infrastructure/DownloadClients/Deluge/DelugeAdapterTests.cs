/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.DownloadClients;
using Listenarr.Domain.Downloads.Exceptions;

namespace Listenarr.Tests.Features.Infrastructure.DownloadClients.Deluge
{
    [Trait("Name", "DelugeAdapterTests")]
    [Trait("Category", "DownloadClientAdapter")]
    [Trait("Third-Party", "Deluge")]
    public class DelugeAdapterTests : BaseTests
    {
        private DownloadClientConfiguration _client = null!;

        public override async Task InitializeAsync()
        {
            await base.InitializeAsync();
            _client = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithId("deluge-1")
                .WithName("Deluge")
                .WithType("deluge")
                .WithHost("localhost")
                .WithPort(8112)
                .WithPassword("deluge")
                .Build());
        }

        [Theory]
        [InlineData("Seeding", 100.0, DownloadItemStatus.Completed)]
        [InlineData("Paused", 100.0, DownloadItemStatus.Completed)]
        [InlineData("Queued", 100.0, DownloadItemStatus.Completed)]
        [InlineData("Downloading", 42.5, DownloadItemStatus.Downloading)]
        [InlineData("Downloading Metadata", 0.0, DownloadItemStatus.Downloading)]
        [InlineData("Checking", 100.0, DownloadItemStatus.Checking)]
        [InlineData("Error", 0.0, DownloadItemStatus.Failed)]
        public async Task GetItemsAsync_MapsDelugeStatesToNormalizedStatuses(string state, double progress, DownloadItemStatus expectedStatus)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse(state, progress, "listenarr");

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            var items = await adapter.GetItemsAsync(_client, CancellationToken.None);

            Assert.Single(items);
            Assert.Equal(expectedStatus, items[0].Status);
            Assert.Equal("ABCDEF1234567890", items[0].DownloadId);
            Assert.Equal("Book.m4b", items[0].Title);
            Assert.Equal("/downloads/Book.m4b", items[0].OutputPath);
        }


        [Fact]
        public async Task FailedTorrentMessage_DoesNotExposeRemoteCredential()
        {
            const string marker = "synthetic-deluge-failure-capability";
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse("Error", 0, "listenarr")
                .Replace("\"message\": \"\"", "\"message\": \"Tracker failure at https://fixture.invalid/" + marker + "\"", StringComparison.Ordinal);
            var adapter = MockUtils.CreateDelugeAdapter(_provider);

            var queue = Assert.Single(await adapter.GetQueueAsync(_client));
            var item = Assert.Single(await adapter.GetItemsAsync(_client));
            Assert.Equal("failed", queue.Status);
            Assert.Equal(DownloadItemStatus.Failed, item.Status);
            Assert.Equal("Deluge reported a failed download. Check Deluge for details.", queue.ErrorMessage);
            Assert.Equal(queue.ErrorMessage, item.Message);
            Assert.DoesNotContain(marker, queue.ErrorMessage!, StringComparison.Ordinal);
        }

        [Theory]
        [InlineData("/downloads/audiobooks", "Book.m4b", "/downloads/audiobooks/Book.m4b")]
        [InlineData(@"C:\Downloads\Audiobooks", "Book.m4b", @"C:\Downloads\Audiobooks\Book.m4b")]
        public async Task GetItemsAsync_PreservesCrossPlatformPathSemantics(string savePath, string name, string expectedPath)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = $$"""
            {
              "id": 1,
              "result": {
                "torrents": {
                  "HASH123": {
                    "name": "{{name}}",
                    "total_size": 100,
                    "total_done": 100,
                    "progress": 100.0,
                    "download_payload_rate": 0,
                    "eta": 0,
                    "state": "Seeding",
                    "save_path": "{{savePath.Replace("\\", "\\\\")}}",
                    "label": "listenarr",
                    "ratio": 1.0,
                    "num_seeds": 1,
                    "num_peers": 0,
                    "time_added": 1700000000,
                    "message": ""
                  }
                }
              },
              "error": null
            }
            """;

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            var items = await adapter.GetItemsAsync(_client, CancellationToken.None);

            Assert.Single(items);
            Assert.Equal(expectedPath, items[0].OutputPath);
        }

        [Fact]
        public async Task GetItemsAsync_FiltersByConfiguredCategory()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = """
            {
              "id": 1,
              "result": {
                "torrents": {
                  "HASH1": {
                    "name": "Book One",
                    "total_size": 100,
                    "total_done": 100,
                    "progress": 100.0,
                    "download_payload_rate": 0,
                    "eta": 0,
                    "state": "Seeding",
                    "save_path": "/downloads",
                    "label": "listenarr",
                    "ratio": 1.0,
                    "num_seeds": 1,
                    "num_peers": 0,
                    "time_added": 1700000000,
                    "message": ""
                  },
                  "HASH2": {
                    "name": "Movie One",
                    "total_size": 100,
                    "total_done": 100,
                    "progress": 100.0,
                    "download_payload_rate": 0,
                    "eta": 0,
                    "state": "Seeding",
                    "save_path": "/downloads",
                    "label": "movies",
                    "ratio": 1.0,
                    "num_seeds": 1,
                    "num_peers": 0,
                    "time_added": 1700000000,
                    "message": ""
                  }
                }
              },
              "error": null
            }
            """;

            var client = await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .WithId("deluge-category-test")
                .WithName("Deluge")
                .WithType("deluge")
                .WithHost("localhost")
                .WithPort(8112)
                .WithPassword("deluge")
                .WithSettings("category", "listenarr")
                .Build());

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            var items = await adapter.GetItemsAsync(client, CancellationToken.None);

            Assert.Single(items);
            Assert.Equal("HASH1", items[0].DownloadId);
            Assert.Equal("listenarr", items[0].Category);
        }

        [Fact]
        public async Task TestConnectionAsync_AuthenticatesAndRequiresDaemonConnection()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse("Seeding", 100.0, "listenarr");

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            var (success, message) = await adapter.TestConnectionAsync(_client, CancellationToken.None);

            Assert.True(success);
            Assert.Contains("connected to Web UI and daemon", message, StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public async Task GetImportItemAsync_MatchesQueueItemByExternalClientId()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse("Seeding", 100.0, "listenarr");

            var download = new Download
            {
                Id = "listenarr-download-1",
                DownloadClientId = _client.Id
            };
            download.SetExternalId("ABCDEF1234567890");

            var fallback = new QueueItem
            {
                Id = "listenarr-download-1",
                Title = "Fallback"
            };

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            var item = await adapter.GetImportItemAsync(_client, download, fallback, null, CancellationToken.None);

            Assert.Equal("ABCDEF1234567890", item.Id);
            Assert.Equal("Book.m4b", item.Title);
            Assert.Equal("completed", item.Status);
        }

        [Fact]
        public async Task GetQueueAsync_WithTrackedIds_ResolvesNormally()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse("Seeding", 100.0, "listenarr");

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            var items = await adapter.GetQueueAsync(_client, ["ABCDEF1234567890"], CancellationToken.None);

            Assert.Single(items);
            Assert.Equal("ABCDEF1234567890", items[0].Id);
            Assert.Equal("completed", items[0].Status);
        }

        [Fact]
        public async Task GetQueueAsync_WithIds_ThrowsPollingException_OnQueueRequestFailure()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.FailRequests = true;

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(
                () => adapter.GetQueueAsync(_client, ["ABCDEF1234567890"]));
        }

        [Fact]
        public async Task GetQueueAsync_WithoutIds_ThrowsPollingException_OnQueueRequestFailure()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.FailRequests = true;

            var adapter = MockUtils.CreateDelugeAdapter(_provider);
            await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() => adapter.GetQueueAsync(_client));
        }

        [Fact]
        public async Task AddAsync_CreatesMissingCategoryBeforeAddingAndAssignsIt()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            _client.Settings = new() { ["category"] = "listenarr" };

            var result = await MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, CreateSubmission());

            Assert.Equal("ABCDEF1234567890", result.ExternalId);
            Assert.Contains("listenarr", mock.Labels);
            Assert.Equal("listenarr", mock.TorrentLabels[result.ExternalId]);
            var calls = mock.RpcCalls.Select(c => c.Method).ToList();
            Assert.True(calls.IndexOf("label.add") < calls.IndexOf("core.add_torrent_file"));
        }

        [Theory]
        [InlineData(false, false)]
        [InlineData(false, true)]
        [InlineData(true, false)]
        [InlineData(true, true)]
        public async Task AddAsync_AppliesPausedSettingToTorrentFilesAndMagnets(bool magnet, bool paused)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            _client.Settings = new() { ["addPaused"] = paused };
            var submission = CreateSubmission();
            if (magnet)
            {
                submission = submission with { TorrentBytes = null, MagnetUri = "magnet:?xt=urn:btih:0123456789012345678901234567890123456789" };
            }

            await MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, submission);

            var call = Assert.Single(mock.RpcCalls, c => c.Method == (magnet ? "core.add_torrent_magnet" : "core.add_torrent_file"));
            var options = call.Parameters[magnet ? 1 : 2];
            Assert.Equal(paused, options.GetProperty("add_paused").GetBoolean());
        }

        [Theory]
        [InlineData(false, "listenarr")]
        [InlineData(true, "Invalid Label")]
        public async Task AddAsync_RejectsInvalidCategoryBeforeAddingTorrent(bool pluginEnabled, string category)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.LabelPluginEnabled = pluginEnabled;
            _client.Settings = new() { ["category"] = category };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, CreateSubmission()));

            Assert.DoesNotContain(mock.RpcCalls, c => c.Method.StartsWith("core.add_torrent", StringComparison.Ordinal));
        }

        [Fact]
        public async Task AddAsync_AcceptsLabelCreatedByConcurrentSubmission()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.CreateLabelThenFail = true;
            _client.Settings = new() { ["category"] = "listenarr" };

            var result = await MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, CreateSubmission());

            Assert.Equal("listenarr", mock.TorrentLabels[result.ExternalId]);
        }

        [Fact]
        public async Task AddAsync_DoesNotSubmitWhenLabelCreationFails()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.FailLabelCreation = true;
            _client.Settings = new() { ["category"] = "listenarr" };

            await Assert.ThrowsAsync<InvalidOperationException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, CreateSubmission()));

            Assert.DoesNotContain(mock.RpcCalls, c => c.Method == "core.add_torrent_file");
        }

        [Theory]
        [InlineData(false, false)]
        [InlineData(false, true)]
        [InlineData(true, false)]
        [InlineData(true, true)]
        public async Task RemoveAsync_PreservesRpcContractForBothConstructionPaths(bool resolveFromDi, bool deleteFiles)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            using var scope = _provider.CreateScope();
            var adapter = resolveFromDi
                ? scope.ServiceProvider.GetServices<IDownloadClientAdapter>().OfType<DelugeAdapter>().Single()
                : MockUtils.CreateDelugeAdapter(_provider);

            var removed = await adapter.RemoveAsync(_client, "ABCDEF1234567890", deleteFiles);

            Assert.True(removed);
            var removal = Assert.Single(mock.RpcCalls, call => call.Method == "core.remove_torrent");
            Assert.Equal("ABCDEF1234567890", removal.Parameters[0].GetString());
            Assert.Equal(deleteFiles, removal.Parameters[1].GetBoolean());
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AddAsync_RollsBackUnlabeledAdditionWithoutDeletingData(bool removalFails)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.FailLabelAssignment = true;
            mock.FailRemoval = removalFails;
            _client.Settings = new() { ["category"] = "listenarr" };

            var error = await Assert.ThrowsAsync<DownloadClientSubmissionException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, CreateSubmission()));

            var removal = Assert.Single(mock.RpcCalls, c => c.Method == "core.remove_torrent");
            Assert.False(removal.Parameters[1].GetBoolean());
            Assert.Equal("ABCDEF1234567890", removal.Parameters[0].GetString());
            Assert.DoesNotContain("ABCDEF1234567890", error.Message, StringComparison.Ordinal);
            if (removalFails) Assert.Contains("Check the torrent in Deluge before retrying.", error.Message, StringComparison.Ordinal);
            else Assert.Contains("removed without deleting its data", error.Message, StringComparison.Ordinal);
        }

        [Fact]
        public async Task AddAsync_DoesNotInventIdentifierForRejectedMagnet()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.ReturnNullAddId = true;
            var submission = CreateSubmission() with { TorrentBytes = null, MagnetUri = "magnet:?xt=urn:btih:0123456789012345678901234567890123456789" };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, submission));
        }

        [Fact]
        public async Task AddAsync_RejectsUnpreparedUrlWithoutSideEffects()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            var submission = CreateSubmission() with { TorrentBytes = null, OriginalLocator = "https://indexer.example/book.torrent" };

            await Assert.ThrowsAsync<DownloadClientSubmissionException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, submission));

            Assert.Equal(0, mock.GetCallCount());
        }

        [Fact]
        public async Task TestConnectionAsync_ReportsMissingLabelPluginWithoutCreatingCategory()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.LabelPluginEnabled = false;
            _client.Settings = new() { ["category"] = "listenarr" };

            var result = await MockUtils.CreateDelugeAdapter(_provider).TestConnectionAsync(_client);

            Assert.False(result.Success);
            Assert.Contains("Label plugin", result.Message);
            Assert.DoesNotContain(mock.RpcCalls, c => c.Method == "label.add");
        }

        [Fact]
        public async Task MarkItemAsImportedAsync_CreatesMissingPostImportCategory()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            _client.Settings = new() { ["postImportCategory"] = "imported" };

            var marked = await MockUtils.CreateDelugeAdapter(_provider).MarkItemAsImportedAsync(_client, "ABCDEF1234567890");

            Assert.True(marked);
            Assert.Equal("imported", mock.TorrentLabels["ABCDEF1234567890"]);
        }

        [Fact]
        public async Task TestConnectionAsync_ReconnectsDisconnectedDaemon()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.DaemonConnected = false;

            var result = await MockUtils.CreateDelugeAdapter(_provider).TestConnectionAsync(_client);

            Assert.True(result.Success);
            Assert.Contains(mock.RpcCalls, c => c.Method == "web.connect");
        }

        [Fact]
        public async Task GetTrackedQueueAsync_FindsRelabeledTorrentWithoutUsingItsTelemetry()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = """{"result":{"torrents":{"ABCDEF1234567890":null}},"error":null}""";
            _client.Settings = new() { ["category"] = "listenarr" };

            var items = await MockUtils.CreateDelugeAdapter(_provider).GetTrackedQueueAsync(_client, ["ABCDEF1234567890"]);

            var item = Assert.Single(items);
            Assert.Equal("ABCDEF1234567890", item.Id);
            Assert.Null(item.ContentPath);
            Assert.Null(item.SourceFiles);
        }

        [Fact]
        public async Task GetTrackedQueueAsync_ThrowsWhenMembershipIsIncomplete()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = """{"result":{},"error":null}""";

            await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).GetTrackedQueueAsync(_client, ["ABCDEF1234567890"]));
        }

        private static PreparedTorrentSubmission CreateSubmission() => new(
            "Book", "Author", "Book", "test", null, "en", 3, "fixture", "ABCDEF1234567890",
            [1, 2, 3], null, "Book.torrent", []);

        [Theory]
        [InlineData("/deluge")]
        [InlineData("/deluge/")]
        [InlineData("deluge")]
        public async Task UrlBase_AuthenticatesAndPollsThroughProxyPrefix(string urlBase)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.CookiePath = "/deluge/";
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse("Seeding", 100, "listenarr");
            _client.Settings = new() { ["urlBase"] = urlBase };
            var adapter = MockUtils.CreateDelugeAdapter(_provider);

            Assert.True((await adapter.TestConnectionAsync(_client)).Success);
            Assert.Single(await adapter.GetQueueAsync(_client));

            Assert.All(mock.RequestHistory, request => Assert.Equal("/deluge/json", request.RequestUri.AbsolutePath));
            Assert.Contains(mock.RpcCalls, call => call.Method == "auth.login");
            Assert.Contains(mock.RpcCalls, call => call.Method == "web.update_ui");
        }

        [Fact]
        public async Task AddAsync_CancelledLabelAssignmentRollsBackWithIndependentToken()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            using var cancellation = new CancellationTokenSource();
            mock.OnLabelAssignment = cancellation.Cancel;
            _client.Settings = new() { ["category"] = "listenarr" };

            await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).AddAsync(_client, CreateSubmission(), cancellation.Token));

            Assert.Single(mock.RpcCalls, call => call.Method == "core.add_torrent_file");
            var removal = Assert.Single(mock.RpcCalls, call => call.Method == "core.remove_torrent");
            Assert.Equal("ABCDEF1234567890", removal.Parameters[0].GetString());
            Assert.False(removal.Parameters[1].GetBoolean());
            Assert.NotNull(mock.RemovalToken);
            Assert.True(mock.RemovalToken.Value.CanBeCanceled);
            Assert.False(mock.RemovalToken.Value.IsCancellationRequested);
        }

        [Fact]
        public async Task TestConnectionAsync_ConcurrentCallsUsePrivateSessions()
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            var adapter = MockUtils.CreateDelugeAdapter(_provider);

            var results = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => adapter.TestConnectionAsync(_client)));

            Assert.All(results, result => Assert.True(result.Success, result.Message));
            Assert.Equal(4, mock.Sessions.Count);
            var cookies = mock.RequestHistory.SelectMany(request => request.GetHeaderValues("Cookie")).ToList();
            Assert.Equal(4, cookies.Distinct(StringComparer.Ordinal).Count());
            Assert.All(cookies.GroupBy(value => value), group => Assert.Equal(2, group.Count()));
        }

        [Theory]
        [InlineData("Paused", "paused", DownloadItemStatus.Paused)]
        [InlineData("Queued", "queued", DownloadItemStatus.Queued)]
        public async Task RoundedProgress_DoesNotCompletePartialPayload(string state, string expectedQueueState, DownloadItemStatus expectedItemState)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.UpdateUiResponseOverride = BuildUpdateUiResponse(state, 100, "listenarr").Replace("\"total_done\": 100", "\"total_done\": 99");
            var adapter = MockUtils.CreateDelugeAdapter(_provider);

            var queue = Assert.Single(await adapter.GetQueueAsync(_client));
            Assert.Equal(expectedQueueState, queue.Status);
            Assert.False(queue.CanMoveFiles);
            Assert.Equal(expectedItemState, Assert.Single(await adapter.GetItemsAsync(_client)).Status);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task GetImportItemAsync_DoesNotTrustCachedPathWhenTorrentCannotBeVerified(bool rpcFails)
        {
            var mock = _provider.GetRequiredService<DelugeApiMock>();
            mock.FailRequests = rpcFails;
            var download = new Download { Id = "tracked-download" };
            download.SetExternalId("ABCDEF1234567890");
            var cached = new QueueItem { Id = "ABCDEF1234567890", ContentPath = "/downloads/replaced-folder" };

            await Assert.ThrowsAsync<DownloadClientAdapterPollingException>(() =>
                MockUtils.CreateDelugeAdapter(_provider).GetImportItemAsync(_client, download, cached));
        }

        private static string BuildUpdateUiResponse(string state, double progress, string label)
            => $$"""
            {
              "id": 1,
              "result": {
                "torrents": {
                  "ABCDEF1234567890": {
                    "name": "Book.m4b",
                    "total_size": 100,
                    "total_done": {{(long)Math.Round(progress)}},
                    "progress": {{progress.ToString(System.Globalization.CultureInfo.InvariantCulture)}},
                    "download_payload_rate": 25,
                    "eta": 60,
                    "state": "{{state}}",
                    "save_path": "/downloads",
                    "label": "{{label}}",
                    "ratio": 1.0,
                    "num_seeds": 1,
                    "num_peers": 0,
                    "time_added": 1700000000,
                    "message": ""
                  }
                }
              },
              "error": null
            }
            """;
    }
}
