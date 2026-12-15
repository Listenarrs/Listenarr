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
        Assert.Equal(expected, LogRedaction.SanitizeWebhookUrl(url));
        Assert.Equal(expected, LogRedaction.SanitizeUrl(url));
        Assert.DoesNotContain("unregistered-secret", LogRedaction.SanitizeWebhookUrl(url));
    }
}
