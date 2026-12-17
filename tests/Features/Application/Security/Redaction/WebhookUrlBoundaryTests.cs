using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Security.Redaction;

[Trait("Name", "WebhookUrlBoundaryTests")]
[Trait("Category", "Security")]
public sealed class WebhookUrlBoundaryTests : BaseTests
{
    [Theory]
    [InlineData("https://api.telegram.org/bot-unregistered-secret/sendMessage?chat_id=unregistered-secret", "https://api.telegram.org")]
    [InlineData("https://discord.com/api/webhooks/unregistered-secret/token", "https://discord.com")]
    [InlineData("https://discord.com./api/webhooks/unregistered-secret/token", "https://discord.com.")]
    [InlineData("https://discord.com\u3002/api/webhooks/unregistered-secret/token", "https://discord.com\u3002")]
    [InlineData("https://hooks.slack.com/services/unregistered-secret/bot/token", "https://hooks.slack.com")]
    [InlineData("https://ntfy.sh/unregistered-secret", "https://ntfy.sh")]
    [InlineData("https://custom.example/any/unregistered-secret?password=value#fragment", "https://custom.example")]
    [InlineData("https://user:unregistered-secret@example.com:8443/hooks/boundary?first=one&access_token=unregistered-secret", "https://example.com:8443")]
    [InlineData("https://example.com/hooks/secret%7Etoken", "https://example.com")]
    [InlineData("http://[::1]:8181/unregistered-secret", "http://[::1]:8181")]
    [InlineData("pushbullet://unregistered-secret", "[invalid-url]")]
    [InlineData("not a URL unregistered-secret", "[invalid-url]")]
    [InlineData("", "[empty-url]")]
    public void UrlDiagnostics_OmitUnregisteredCredentials(string url, string expected)
    {
        Assert.Equal(expected, LogRedaction.SanitizeUrl(url));
        Assert.DoesNotContain("unregistered-secret", LogRedaction.SanitizeWebhookUrl(url));
    }

    [Theory]
    [InlineData("https://discord.com/api/webhooks/private-id/private-token", "https://discord.com/api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://discordapp.com./api/webhooks/private-id/private-token", "https://discordapp.com./api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://hooks.slack.com/services/private-team/private-bot/private-token", "https://hooks.slack.com/services/<redacted>/<redacted>/<redacted>")]
    [InlineData("https://api.telegram.org/botprivate-token/sendMessage?chat_id=private-chat", "https://api.telegram.org/bot<redacted>/sendMessage")]
    [InlineData("https://api.pushover.net/1/messages.json?token=private-token", "https://api.pushover.net/1/messages.json")]
    [InlineData("https://api.pushbullet.com/v2/pushes?token=private-token", "https://api.pushbullet.com/v2/pushes")]
    [InlineData("https://discord.com.evil.example/api/webhooks/private-id/private-token", "[webhook destination omitted]")]
    [InlineData("https://private-host-key.example/hook", "[webhook destination omitted]")]
    [InlineData("https://ntfy.sh.private-host-key.example/topic", "[webhook destination omitted]")]
    [InlineData("https://ntfy.sh/private-topic", "https://ntfy.sh")]
    [InlineData("https://discord.com/custom/private-token", "https://discord.com")]
    public void WebhookDiagnostics_UseFixedProviderRoutes(string url, string expected)
    {
        Assert.Equal(expected, LogRedaction.SanitizeWebhookUrl(url));
    }

    [Theory]
    [InlineData("https://private-host-key.example/api", "private-host-key")]
    [InlineData("https://example.com/private-path", "example.com/private-path")]
    [InlineData("https://PRIVATE-HOST-KEY.example/", "private-host-key")]
    public void UrlDiagnostics_OmitOriginContainingConfiguredSecret(string url, string secret)
    {
        Assert.Equal("[redacted-url]", LogRedaction.SanitizeUrl(url, [secret]));
    }
}
