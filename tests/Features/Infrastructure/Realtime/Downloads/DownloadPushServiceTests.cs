using System.Text.Json;
using Listenarr.Infrastructure.Realtime.Downloads;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.Downloads
{
    [Trait("Name", "DownloadPushServiceTests")]
    [Trait("Category", "Realtime")]
    public class DownloadPushServiceTests : BaseTests
    {
        [Theory]
        [InlineData("ClientContentPath")]
        [InlineData("ClientContentFingerprints")]
        public async Task HandlePushAsync_DoesNotSendClientLocalMetadata(string hiddenKey)
        {
            // Given a download that was pushed recently, so this push is broadcast
            var download = new DownloadBuilder().WithId("d-pushed").Build();
            download.SetMetadata(hiddenKey, "hidden-value");
            download.SetMetadata("ClientState", "visible-value");
            using var cache = new MemoryCache(new MemoryCacheOptions());
            cache.Set("download_push_d-pushed", true);
            object?[]? sent = null;
            var proxy = new Mock<IClientProxy>();
            proxy.Setup(p => p.SendCoreAsync("DownloadUpdate", It.IsAny<object?[]>(), It.IsAny<CancellationToken>()))
                .Callback<string, object?[], CancellationToken>((_, args, _) => sent = args)
                .Returns(Task.CompletedTask);
            var hub = new Mock<IHubContext<DownloadHub>>();
            hub.Setup(h => h.Clients.All).Returns(proxy.Object);
            var service = new DownloadPushService(hub.Object, cache, NullLogger<DownloadPushService>.Instance);

            // When
            await service.HandlePushAsync(download);

            // Then
            var payload = JsonSerializer.Serialize(sent);
            Assert.Contains("visible-value", payload);
            Assert.DoesNotContain("hidden-value", payload);
        }
    }
}
