using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Security.Redaction;

[Collection(ProcessEnvironmentCollection.Name)]
[Trait("Name", "WebhookUrlBoundaryTests")]
[Trait("Category", "Security")]
public sealed class WebhookUrlBoundaryTests : BaseTests
{
    [Theory]
    [InlineData("boundary?first=one", "https://example.com/hooks/boundary?first=one&access_token=private")]
    [InlineData("boundary#first=one", "https://example.com/hooks/boundary#first=one&access_token=private")]
    [InlineData("https://example.com/hooks/boundary?first=one", "https://example.com/hooks/boundary?first=one&access_token=private")]
    public void CrossingDelimiter_OmitsUrl(string secret, string url)
    {
        var previous = Environment.GetEnvironmentVariable("TOKEN");
        try
        {
            Environment.SetEnvironmentVariable("TOKEN", secret);
            Assert.Equal("[redacted-url]", LogRedaction.SanitizeWebhookUrl(url));
        }
        finally
        {
            Environment.SetEnvironmentVariable("TOKEN", previous);
        }
    }

    [Theory]
    [InlineData("https://user:password@example.com:8443/hooks/channel?token=private#fragment", "https://example.com:8443/hooks/channel")]
    [InlineData("https://example.com/hooks/channel#fragment?token=private", "https://example.com/hooks/channel")]
    [InlineData("https://api.pushbullet.com/v2/pushes?token=private", "https://api.pushbullet.com/v2/pushes")]
    [InlineData("https://discord.com/api/%77ebhooks/id/private", "https://discord.com/api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://hooks.slack.com/%73ervices/team/private", "https://hooks.slack.com/services/<redacted>/<redacted>")]
    [InlineData("https://api.telegram.org/%62otprivate/sendMessage", "https://api.telegram.org/bot<redacted>/sendMessage")]
    [InlineData("https://discord.com/unknown/private", "https://discord.com/<redacted>")]
    [InlineData("https://hooks.slack.com/unknown/private", "https://hooks.slack.com/<redacted>")]
    [InlineData("https://api.telegram.org/unknown/private", "https://api.telegram.org/<redacted>")]
    [InlineData("https://discord.com./api/webhooks/id/private", "https://discord.com./api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://canary.discord.com./api/webhooks/id/private", "https://canary.discord.com./api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://discordapp.com./api/webhooks/id/private", "https://discordapp.com./api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://hooks.slack.com./services/team/private", "https://hooks.slack.com./services/<redacted>/<redacted>")]
    [InlineData("https://api.telegram.org./botprivate/sendMessage", "https://api.telegram.org./bot<redacted>/sendMessage")]
    [InlineData("not a valid URL?token=private", "[invalid-url]")]
    [InlineData("", "[empty-url]")]
    public void RemovesCredentialsAndKeepsUsefulContext(string url, string expected)
        => Assert.Equal(expected, LogRedaction.SanitizeWebhookUrl(url));
    [Theory]
    [InlineData("https://discord.com\u3002/api/webhooks/id/private")]
    [InlineData("https://discord.com\uff0e/api/webhooks/id/private")]
    [InlineData("https://discord.com\uff61/api/webhooks/id/private")]
    [InlineData("https://\uff44\uff49\uff53\uff43\uff4f\uff52\uff44.com/api/webhooks/id/private")]
    [InlineData("https://hooks.slack.com\u3002/services/team/private")]
    [InlineData("https://api.telegram.org\u3002/botprivate/sendMessage")]
    public void DnsEquivalentProviderHost_MasksCredential(string url)
    {
        var sanitized = LogRedaction.SanitizeWebhookUrl(url);
        Assert.DoesNotContain("private", sanitized);
        Assert.Contains("<redacted>", sanitized);
    }
}
