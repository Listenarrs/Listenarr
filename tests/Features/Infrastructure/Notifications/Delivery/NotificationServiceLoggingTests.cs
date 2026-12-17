using System.Net;
using System.Text.Json.Nodes;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Notifications.Delivery;

[Trait("Name", "NotificationServiceLoggingTests")]
[Trait("Category", "Security")]
public sealed class NotificationServiceLoggingTests : BaseTests
{
    public static IEnumerable<object[]> DeliveryCases()
    {
        string[] urls =
        [
            "https://api.pushover.net/1/messages.json?token=private-credential&user=private-user",
            "https://api.telegram.org/botprivate-credential/sendMessage?chat_id=private-user",
            "https://discord.com/api/webhooks/private-user/private-credential",
            "https://discordapp.com/api/webhooks/private-user/private-credential",
            "https://hooks.slack.com/services/private-user/private-bot/private-credential",
            "https://api.pushbullet.com/v2/pushes?token=private-credential",
            "https://ntfy.sh/topic?token=private-credential",
            "https://ntfy.sh/private-credential",
            "https://custom.example/hooks/private-credential",
            "https://private-credential.custom.example/hooks/channel",
            "https://example.com/hooks/channel?token=private-credential",
            "https://discord.com./api/webhooks/private-user/private-credential",
            "https://discordapp.com./api/webhooks/private-user/private-credential",
            "https://hooks.slack.com./services/private-user/private-bot/private-credential",
            "https://api.telegram.org./botprivate-credential/sendMessage?chat_id=private-user",
            "https://discord.com\u3002/api/webhooks/private-user/private-credential",
            "https://\uff44\uff49\uff53\uff43\uff4f\uff52\uff44.com/api/webhooks/private-user/private-credential"
        ];
        foreach (var url in urls)
            foreach (var outcome in new[] { "success", "response", "http-error", "error" })
                yield return new object[] { url, outcome };
    }

    [Theory]
    [MemberData(nameof(DeliveryCases))]
    public async Task Delivery_DoesNotLogCredentialsInStateOrExceptions(string url, string outcome)
    {
        // Given: credentials exist only in settings, and remote failures echo them.
        var logs = new List<string>();
        var logger = new Mock<ILogger<NotificationService>>();
        logger.Setup(l => l.Log(It.IsAny<LogLevel>(), It.IsAny<EventId>(), It.IsAny<It.IsAnyType>(),
                It.IsAny<Exception?>(), (Func<It.IsAnyType, Exception?, string>)It.IsAny<object>()))
            .Callback(new InvocationAction(call =>
            {
                logs.Add(call.Arguments[2]?.ToString() ?? "");
                logs.Add(call.Arguments[3]?.ToString() ?? "");
                if (call.Arguments[2] is IEnumerable<KeyValuePair<string, object?>> state)
                    logs.AddRange(state.Select(pair => pair.Value?.ToString() ?? ""));
            }));
        var handler = new Mock<HttpMessageHandler>();
        var requests = new List<string>();
        handler.Protected().Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .Returns(async (HttpRequestMessage request, CancellationToken _) =>
            {
                requests.Add(request.RequestUri + " " + request.Headers + " "
                    + (request.Content == null ? "" : await request.Content.ReadAsStringAsync()));
                if (outcome == "http-error")
                    throw new HttpRequestException(url, new Exception("private-credential"));
                if (outcome == "error")
                    throw new InvalidOperationException(url, new Exception("private-credential"));
                return new HttpResponseMessage(outcome == "success" ? HttpStatusCode.OK : HttpStatusCode.BadRequest)
                {
                    Content = new StringContent(url + " private-credential private-user\r\nFORGED-LOG")
                };
            });
        using var client = new HttpClient(handler.Object);
        var config = new Mock<IConfigurationService>();
        config.Setup(c => c.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });
        var builder = new Mock<INotificationPayloadBuilder>();
        builder.Setup(b => b.CreateDiscordPayloadWithAttachmentAsync(It.IsAny<string>(), It.IsAny<object>(),
                It.IsAny<string?>(), It.IsAny<HttpClient>(), It.IsAny<IRequestContextAccessor?>(),
                It.IsAny<Action<string>?>(), It.IsAny<Action<Exception, string>?>(), It.IsAny<string?>()))
            .ReturnsAsync((new JsonObject { ["content"] = "payload-private-text" }, (NotificationAttachmentInfo?)null));
        var service = new NotificationService(client, logger.Object, config.Object, builder.Object, Mock.Of<IRequestContextAccessor>());

        // When
        await service.SendNotificationAsync("book-added", new { AudiobookTitle = "payload-private-text" }, url, ["book-added"]);

        // Then: the credential still reaches the HTTP request, but no log surface receives it.
        var sent = Assert.Single(requests);
        Assert.Contains("private-credential", sent);
        Assert.NotEmpty(logs);
        var combined = string.Join("\n", logs);
        Assert.DoesNotContain("private-credential", combined);
        Assert.DoesNotContain("private-user", combined);
        Assert.DoesNotContain("payload-private-text", combined);
        Assert.DoesNotContain("FORGED-LOG", combined);
        if (outcome == "response") Assert.Contains("BadRequest", combined);
        if (outcome == "http-error") Assert.Contains("HttpRequestException", combined);
        if (outcome == "error") Assert.Contains("InvalidOperationException", combined);
    }

    [Fact]
    public async Task DiscordMultipartAttachment_PreservesFilenameWithoutLoggingIt()
    {
        const string marker = "synthetic-attachment-name";
        var logs = new CredentialLogRecorder<NotificationService>();
        var handler = new Mock<HttpMessageHandler>();
        string? sent = null;
        handler.Protected().Setup<Task<HttpResponseMessage>>("SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .Returns(async (HttpRequestMessage request, CancellationToken ct) =>
            {
                sent = await request.Content!.ReadAsStringAsync(ct);
                return new HttpResponseMessage(HttpStatusCode.OK);
            });
        using var client = new HttpClient(handler.Object);
        var config = new Mock<IConfigurationService>();
        config.Setup(c => c.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });
        var builder = new Mock<INotificationPayloadBuilder>();
        builder.Setup(b => b.CreateDiscordPayloadWithAttachmentAsync(It.IsAny<string>(), It.IsAny<object>(),
                It.IsAny<string?>(), It.IsAny<HttpClient>(), It.IsAny<IRequestContextAccessor?>(),
                It.IsAny<Action<string>?>(), It.IsAny<Action<Exception, string>?>(), It.IsAny<string?>()))
            .ReturnsAsync((new JsonObject(), new NotificationAttachmentInfo
            {
                Filename = marker + ".jpg",
                ContentType = "image/jpeg",
                ImageData = [1, 2, 3]
            }));
        var service = new NotificationService(client, logs, config.Object, builder.Object, Mock.Of<IRequestContextAccessor>());
        await service.SendNotificationAsync("book-added", new { title = "fixture" },
            "https://discord.com/api/webhooks/123/token", ["book-added"]);
        Assert.Contains(marker, sent!);
        Assert.Contains(logs.Lines, line => line.Contains("Attachment size=3", StringComparison.Ordinal));
        logs.AssertNoCredentials(marker);
    }

    [Fact]
    public async Task SystemNotification_ConfigurationFailureDoesNotLogNestedException()
    {
        const string marker = "synthetic-notification-config-key";
        var logs = new CredentialLogRecorder<NotificationService>();
        var config = new Mock<IConfigurationService>();
        config.Setup(c => c.GetApplicationSettingsAsync())
            .ThrowsAsync(new HttpRequestException(marker, new Exception(marker), HttpStatusCode.ServiceUnavailable));
        using var client = new HttpClient();
        var service = new NotificationService(client, logs, config.Object, Mock.Of<INotificationPayloadBuilder>());
        await service.SendSystemNotificationAsync("fixture", "fixture");
        logs.AssertNoCredentials(marker);
        Assert.Contains(logs.Lines, line => line.Contains("HttpStatus = 503", StringComparison.Ordinal));
    }
}
