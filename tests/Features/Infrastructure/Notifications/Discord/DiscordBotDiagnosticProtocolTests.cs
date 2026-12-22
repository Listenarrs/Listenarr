using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.Notifications.Discord;

[Trait("Name", "DiscordBotDiagnosticProtocolTests")]
[Trait("Category", "Security")]
public sealed class DiscordBotDiagnosticProtocolTests : BaseTests
{
    [Theory]
    [InlineData("""{"version":1,"event":"discord.commands.registration_failed","fields":{"statusCode":403}}""", "statusCode=403", LogLevel.Error)]
    [InlineData("""{"version":1,"event":"discord.commands.registration_failed","fields":{"statusCode":null}}""", "statusCode=unknown", LogLevel.Error)]
    [InlineData("""{"version":1,"event":"discord.session.cleanup_completed","fields":{"count":3,"remaining":2}}""", "count=3 remaining=2", LogLevel.Debug)]
    [InlineData("""{"version":1,"event":"discord.commands.registering","fields":{"guild":true}}""", "guild=true", LogLevel.Information)]
    public void KnownEvents_RetainTypedFieldsAndManifestSeverity(string line, string expected, LogLevel level)
    {
        var logger = new Mock<ILogger>();
        Assert.True(DiscordBotDiagnosticProtocol.TryLog(line, logger.Object));
        Assert.Contains(logger.Invocations, invocation =>
            invocation.Method.Name == "Log" &&
            Equals(invocation.Arguments[0], level) &&
            invocation.Arguments[2]?.ToString()?.Contains(expected, StringComparison.Ordinal) == true &&
            invocation.Arguments[3] == null);
    }

    [Theory]
    [InlineData("""{"version":1,"event":"credential-marker","fields":{}}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registered","fields":{},"message":"credential-marker"}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registered","fields":{},"level":"error"}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registered","event":"credential-marker","fields":{}}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registration_failed","fields":{"statusCode":"credential-marker"}}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registration_failed","fields":{"statusCode":403,"statusCode":500}}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registration_failed","fields":{"statusCode":600}}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registering","fields":{"guild":1}}""")]
    [InlineData("""{"version":1,"event":"discord.session.cleanup_completed","fields":{"count":-1,"remaining":2}}""")]
    [InlineData("""{"version":1,"event":"discord.session.cleanup_completed","fields":{"count":1}}""")]
    [InlineData("""{"version":2,"event":"discord.commands.registered","fields":{}}""")]
    [InlineData("""{"version":1,"event":"discord.commands.registered","fields":[] }""")]
    [InlineData("""{"version":1,"event":"\ud800","fields":{}}""")]
    [InlineData("{credential-marker")]
    public void UntrustedEvents_AreRejectedWithoutLogging(string line)
    {
        var logger = new Mock<ILogger>();
        Assert.False(DiscordBotDiagnosticProtocol.TryLog(line, logger.Object));
        Assert.Empty(logger.Invocations);
    }

    [Fact]
    public void OversizedEvent_IsRejectedWithoutLogging()
    {
        var logger = new Mock<ILogger>();
        Assert.False(DiscordBotDiagnosticProtocol.TryLog("{" + new string('x', 2048), logger.Object));
        Assert.Empty(logger.Invocations);
    }

    [Fact]
    public async Task OutputReader_DrainsOversizedLinesAndResumesAtNextLine()
    {
        const string valid = """{"version":1,"event":"discord.commands.registration_failed","fields":{"statusCode":403}}""";
        // CR at the end of a read buffer, LF in the next read; the suffix of
        // an oversized line must not become a trusted event.
        var prefix = new string('x', 4095 - valid.Length) + valid;
        using var reader = new StringReader(prefix + "\r\n" + valid + "\n" + new string('y', 1024) + "\r" + new string('z', 1025));
        var lines = new List<string?>();
        await DiscordBotOutputReader.ReadAsync(reader, lines.Add);
        Assert.Equal(new string?[] { null, valid, new string('y', 1024), null }, lines);
    }

    [Theory]
    [InlineData("")]
    [InlineData("first\n\nlast\r\n")]
    [InlineData("first\rlast")]
    [InlineData("\r\n")]
    public async Task OutputReader_MatchesReadLineSemanticsForBoundedInput(string input)
    {
        using var reference = new StringReader(input);
        var expected = new List<string?>();
        while (reference.ReadLine() is { } line) expected.Add(line);
        using var reader = new StringReader(input);
        var actual = new List<string?>();
        await DiscordBotOutputReader.ReadAsync(reader, actual.Add);
        Assert.Equal(expected, actual);
    }
}
