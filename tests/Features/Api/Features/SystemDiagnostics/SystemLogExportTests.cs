using System.Text;
using Listenarr.Domain.SystemDiagnostics;
using Microsoft.AspNetCore.Mvc;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.SystemDiagnostics;

[Trait("Name", "SystemLogExportTests")]
[Trait("Category", "Api")]
public sealed class SystemLogExportTests : BaseTests
{
    [Fact]
    public async Task DownloadLogs_PreservesStoredLogBytesWithoutAddresses()
    {
        var service = new Mock<ISystemService>();
        var fs = CreateFileSystem();
        const string path = "listenarr-current.log";
        var bytes = System.Text.Encoding.UTF8.GetBytes("[DBG] HTTP Pipeline completed Status=200 DurationMs=12\n[INF] historical entry\n");
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        fs.Setup(s => s.FileExists(path)).Returns(true);
        fs.Setup(s => s.OpenSharedRead(path)).Returns(() => new MemoryStream(bytes, writable: false));
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var exported = await ReadExportAsync(controller);
        Assert.Equal(bytes, exported);
        fs.Verify(f => f.ReadAllBytes(It.IsAny<string>()), Times.Never);
    }

    [Fact]
    public async Task ViewerAndFallbackExport_RetainSafeDiagnosticDetails()
    {
        var service = new Mock<ISystemService>();
        var fs = CreateFileSystem();
        var entries = new List<LogEntry>
        {
            new() { Timestamp = DateTime.UtcNow, Level = "Debug", Message = "HTTP Pipeline completed Status=200 DurationMs=12", Source = "HTTP" }
        };
        service.Setup(s => s.GetLogFilePath()).Returns("missing.log");
        service.Setup(s => s.GetRecentLogs(It.IsAny<int>())).Returns(entries);
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        Assert.Equal(entries, Assert.IsType<OkObjectResult>(controller.GetLogs().Result).Value);
        Assert.Contains(entries[0].Message, System.Text.Encoding.UTF8.GetString(await ReadExportAsync(controller)));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task DownloadLogs_AnonymizesAddressesConsistentlyWithoutChangingViewerOrStoredLogs(bool storedFile)
    {
        const string raw = """
            [DBG] Binding to values defined by URLS instead 'http://*:4545'.
            [DBG] Binding to values defined by URLS instead 'http://+:4546'.
            [DBG] [Listenarr.Infrastructure.DownloadClients.Deluge.DelugeAdapter] Operation=Deluge.auth.login Destination=http://Media-Server.local:8080/json
            [DBG] Destination=https://media-server.LOCAL.:443/api Status=200 DurationMs=3.5
            [DBG] media-server.local connection failed
            [DBG] Destination=http://192.168.1.50:6789/xmlrpc
            [DBG] RemoteIp=::ffff:192.168.1.50
            [DBG] Destination=http://[2001:db8::1]:9091/transmission/rpc
            [DBG] Connection closed by 2001:0DB8:0000:0000:0000:0000:0000:0001
            [DBG] Destination=http://fixture-user:fixture-password@nas:80/api
            [DBG] Host=nas:8081 and endpoint nas:8082
            [DBG] Sharing \\nas\books
            [DBG] Destination=http://other.local:8080/api
            [DBG] Failed to resolve host unknown.example.invalid
            [DBG] Peer 203.0.113.9.
            [DBG] Scoped URL=http://[fe80::1%25eth0]:443/api peer=fe80::1%eth0 other=http://[fe80::1%25eth1]:443/api
            [DBG] Status:200 2026-12-19 12:52:12 Version=5.2.3.4
            """;
        var bytes = System.Text.Encoding.UTF8.GetBytes(raw);
        var service = new Mock<ISystemService>();
        var fs = CreateFileSystem();
        const string path = "listenarr-current.log";
        var entries = raw.Split('\n').Select(message => new LogEntry
        {
            Timestamp = DateTime.UtcNow,
            Level = "Debug",
            Message = message,
            Source = "Listenarr.Infrastructure.DownloadClients.Deluge.DelugeAdapter",
            Exception = message.Contains("RemoteIp=", StringComparison.Ordinal) ? "Socket closed at 192.168.1.50" : null
        }).ToList();
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        service.Setup(s => s.GetRecentLogs(It.IsAny<int>())).Returns(entries);
        fs.Setup(s => s.FileExists(path)).Returns(storedFile);
        fs.Setup(s => s.OpenSharedRead(path)).Returns(() => new MemoryStream(bytes, writable: false));
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var exported = System.Text.Encoding.UTF8.GetString(
            await ReadExportAsync(controller));
        Assert.Contains("http://*:4545", exported);
        Assert.Contains("http://+:4546", exported);
        Assert.Contains("http://[HOST-1]:8080/json", exported);
        Assert.Contains("https://[HOST-1]:443/api", exported);
        Assert.Contains("[HOST-1] connection failed", exported);
        Assert.Contains("http://[HOST-2]:6789/xmlrpc", exported);
        Assert.Contains("RemoteIp=[HOST-2]", exported);
        if (!storedFile) Assert.Contains("Exception: Socket closed at [HOST-2]", exported);
        Assert.Contains("http://[HOST-3]:9091/transmission/rpc", exported);
        Assert.Contains("Connection closed by [HOST-3]", exported);
        Assert.Contains("http://[HOST-4]:80/api", exported);
        Assert.Contains("Host=[HOST-4]:8081 and endpoint [HOST-4]:8082", exported);
        Assert.Contains(@"Sharing \\[HOST-4]\books", exported);
        Assert.Contains("http://[HOST-5]:8080/api", exported);
        Assert.Contains("Failed to resolve host [HOST-6]", exported);
        Assert.Contains("Peer [HOST-7].", exported);
        Assert.Contains("Scoped URL=http://[HOST-8]:443/api peer=[HOST-8] other=http://[HOST-9]:443/api", exported);
        Assert.Contains("Status:200 2026-12-19 12:52:12 Version=5.2.3.4", exported);
        Assert.Contains("Listenarr.Infrastructure.DownloadClients.Deluge.DelugeAdapter", exported);
        Assert.Contains("Operation=Deluge.auth.login", exported);
        Assert.Contains("DurationMs=3.5", exported);
        foreach (var original in new[] { "media-server.local", "192.168.1.50", "2001:db8::1", "2001:0DB8", "fixture-user", "fixture-password", "nas:", "other.local", "unknown.example.invalid", "203.0.113.9", "fe80::1", "eth0", "eth1" })
            Assert.DoesNotContain(original, exported, StringComparison.OrdinalIgnoreCase);

        Assert.Equal(raw, System.Text.Encoding.UTF8.GetString(bytes));
        var viewed = Assert.IsType<List<LogEntry>>(Assert.IsType<OkObjectResult>(controller.GetLogs().Result).Value);
        Assert.Equal(entries, viewed);
        Assert.Contains("http://Media-Server.local:8080/json", viewed[2].Message);
    }

    [Fact]
    public async Task DownloadLogs_RetainsAliasesAcrossLargeLogChunks()
    {
        const string first = "Destination=http://first.local:8080/api\n";
        const string last = "Destination=http://second.local:6789/api\nDestination=http://first.local:9091/api\n";
        var raw = first + string.Concat(Enumerable.Repeat("Ordinary log message without a network address\n", 12000)) + last;
        var service = new Mock<ISystemService>();
        var fs = CreateFileSystem();
        const string path = "listenarr-current.log";
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        fs.Setup(s => s.FileExists(path)).Returns(true);
        fs.Setup(s => s.OpenSharedRead(path)).Returns(() => new MemoryStream(System.Text.Encoding.UTF8.GetBytes(raw), writable: false));
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var exported = System.Text.Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.StartsWith("Destination=http://[HOST-1]:8080/api\n", exported);
        Assert.EndsWith("Destination=http://[HOST-2]:6789/api\nDestination=http://[HOST-1]:9091/api\n", exported);
        Assert.DoesNotContain("first.local", exported);
        Assert.DoesNotContain("second.local", exported);
    }
    [Fact]
    public async Task DownloadLogs_StartsFreshAliasMapForEveryExport()
    {
        var service = new Mock<ISystemService>();
        var fs = CreateFileSystem();
        const string path = "listenarr-current.log";
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        fs.Setup(s => s.FileExists(path)).Returns(true);
        using var firstInput = new MemoryStream(System.Text.Encoding.UTF8.GetBytes("http://first.local/api http://second.local:8080/api"), writable: false);
        using var secondInput = new MemoryStream(System.Text.Encoding.UTF8.GetBytes("http://second.local:8080/api http://first.local/api"), writable: false);
        fs.SetupSequence(s => s.OpenSharedRead(path))
            .Returns(firstInput)
            .Returns(secondInput);
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var first = System.Text.Encoding.UTF8.GetString(await ReadExportAsync(controller));
        var second = System.Text.Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("http://[HOST-1]/api http://[HOST-2]:8080/api", first);
        Assert.Equal("http://[HOST-1]:8080/api http://[HOST-2]/api", second);
    }
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task LogReadFailure_DoesNotExposeExceptionMessage(bool export)
    {
        const string secret = "synthetic-log-access-error-credential";
        var service = new Mock<ISystemService>();
        service.Setup(s => s.GetLogFilePath()).Throws(new IOException(secret));
        service.Setup(s => s.GetRecentLogs(It.IsAny<int>())).Throws(new IOException(secret));
        var logs = new CredentialLogRecorder<SystemController>();
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            logs, Mock.Of<IFileSystem>());

        var result = export ? await controller.DownloadLogs() : controller.GetLogs().Result;
        Assert.Equal(500, Assert.IsType<ObjectResult>(result).StatusCode);
        logs.AssertNoCredentials(secret);
        Assert.Contains(logs.Lines, line => line.Contains("IOException", StringComparison.Ordinal));
    }
    [Fact]
    public async Task DownloadLogs_PreservesNumericPortOnBareEndpointNamedHost()
    {
        var input = new SnapshotFixture("Host:8080 http://host:9091/api Status:200 DurationMs=3.5");
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);
        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("[HOST-1]:8080 http://[HOST-1]:9091/api Status:200 DurationMs=3.5", exported);
    }

    [Fact]
    public async Task DownloadLogs_WildcardExceptionDoesNotExposeUrlCredentials()
    {
        var input = new SnapshotFixture("http://*:4545 http://+:4546 http://user:fixture-secret@*:4545 http://user:fixture-secret@+:4546");
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("http://*:4545 http://+:4546 http://[HOST-1]:4545 http://[HOST-2]:4546", exported);
    }

    [Fact]
    public async Task DownloadLogs_RedactsHistoricalUrlCredentialsAndKeyIds()
    {
        const string raw = "https://discord.com/api/webhooks/123/fixture-webhook-secret " +
            "http://indexer.local:8080/api?apikey=fixture-query-secret#fixture-fragment " +
            "https://indexer.local/fixture-path-secret?token=fixture-token " +
            "Key {b0ad844a-4b7d-4f98-a839-a863926d7a83} may be persisted " +
            "?apikey=fragment-secret&token=another-secret&auth=auth-secret&key=key-secret&sig=sig-secret&signature=signature-secret&X-Api-Key=header-secret magnet:?xt=urn:btih:hash&tr=fixture-tracker-secret";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("https://[HOST-1]/<redacted> http://[HOST-2]:8080/api?[redacted] " +
            "https://[HOST-2]/<redacted>?[redacted] Key [key-id omitted] may be persisted " +
            "?apikey=[redacted]&token=[redacted]&auth=[redacted]&key=[redacted]&sig=[redacted]&signature=[redacted]&X-Api-Key=[redacted] magnet:?[redacted]", exported);
    }

    [Theory]
    [InlineData("https://indexer.local/api?token=prefix'fixture-secret&extra=fixture-extra", "https://[HOST-1]/api?[redacted]")]
    [InlineData("https://indexer.local/prefix'fixture-secret", "https://[HOST-1]/<redacted>")]
    [InlineData("https://user:prefix'fixture-secret@indexer.local/api", "https://[HOST-1]/api")]
    [InlineData("https://user:prefix(fixture-secret)@indexer.local/api", "https://[HOST-1]/api")]
    [InlineData("?password=prefix'fixture-secret&ordinary=visible", "?password=[redacted]&ordinary=visible")]
    [InlineData("magnet:?xt=urn:btih:fixture-hash&tr=http://indexer.local/prefix'fixture-secret", "magnet:?[redacted]")]
    [InlineData("Fetching 'https://indexer.local:443/api?token=prefix'fixture-secret'.", "Fetching 'https://[HOST-1]:443/api?[redacted]'.")]
    [InlineData("Binding 'http://*:4545'.", "Binding 'http://*:4545'.")]
    [InlineData("Connecting (http://indexer.local:8080).", "Connecting (http://[HOST-1]:8080).")]
    [InlineData("https://host.example/<redacted>/MARKERONE", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<REDACTED>/MARKERONE", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<Redacted>/MARKERONE", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<redacted>/api?token=fixture", "https://[HOST-1]/<redacted>/api?[redacted]")]
    [InlineData("https://host.example/<REDACTED>/api?token=fixture", "https://[HOST-1]/<redacted>/api?[redacted]")]
    [InlineData("https://discord.com/api/webhooks/<redacted>/<redacted>", "https://[HOST-1]/api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://discord.com/api/webhooks/<REDACTED>/<Redacted>", "https://[HOST-1]/api/webhooks/<redacted>/<redacted>")]
    [InlineData("https://hooks.slack.com/services/<redacted>/<redacted>/<redacted>", "https://[HOST-1]/services/<redacted>/<redacted>/<redacted>")]
    [InlineData("https://hooks.slack.com/services/<REDACTED>/<redacted>/<Redacted>", "https://[HOST-1]/services/<redacted>/<redacted>/<redacted>")]
    [InlineData("https://api.telegram.org/bot<redacted>/sendMessage", "https://[HOST-1]/bot<redacted>/sendMessage")]
    [InlineData("https://api.telegram.org/bot<REDACTED>/sendMessage", "https://[HOST-1]/bot<redacted>/sendMessage")]
    [InlineData("https://host.example/api<end>", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/api/<S3CR3T>", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<redacted >/S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/< redacted>/S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<redacted/S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<redacted><redacted>/S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/path?x=<redacted>/S3CR3T", "https://[HOST-1]/<redacted>?[redacted]")]
    [InlineData("https://host.example/path#<redacted>/S3CR3T", "https://[HOST-1]/<redacted>?[redacted]")]
    [InlineData("https://<redacted>@host.example/S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("https://user:<redacted>@host.example/api", "https://[HOST-1]/api")]
    [InlineData("http://[<S3CR3T>]:8080/api", "http://[HOST-1]:8080/api")]
    [InlineData("http://[::1<S3CR3T>]:8080/api", "http://[HOST-1]:8080/api")]
    [InlineData("http://[::1]<S3CR3T>/api", "http://[HOST-1]/<redacted>")]
    [InlineData("http://[:<1]:8080/botS3CR3T/sendMessage", "http://[HOST-1]:8080/<redacted>")]
    [InlineData("http://[:<S3CR3T]:8080/api", "http://[HOST-1]:8080/api")]
    [InlineData("http://[<S3CR3T> /api", "http://[HOST-1]")]
    [InlineData("http://[<S3CR3T> /api\nnext", "http://[HOST-1]\nnext")]
    [InlineData("http://[<S3CR3T>", "http://[HOST-1]")]
    [InlineData("http://[S3CR3\"T]:8080/api", "http://[HOST-1]:8080/api")]
    [InlineData("http://[<S3C\"R3T>]:8080/api", "http://[HOST-1]:8080/api")]
    [InlineData("http://[::1\"]<S3CR3T>/api", "http://[HOST-1]/<redacted>")]
    [InlineData("https://host.example{S3CR3T}", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example>S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("<https://host.example>", "<https://[HOST-1]>")]
    [InlineData("{https://host.example}", "{https://[HOST-1]}")]
    [InlineData("https://host.example/<foo\"S3CR3T>", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<redact\"S3CR3T>", "https://[HOST-1]/<redacted>")]
    [InlineData("https://user\"S3CR3T\"@host.example/path?token=S3CR3T2", "https://[HOST-1]/<redacted>?[redacted]")]
    [InlineData("https://host.example\"<S3CR3T>/api", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/api\"S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<redacted>\"/S3CR3T", "https://[HOST-1]/<redacted>")]
    [InlineData("\"https://host.example/api\" next", "\"https://[HOST-1]/api\" next")]
    [InlineData("\"https://user\"S3CR3T\"@host.example/api\"", "\"https://[HOST-1]/<redacted>\"")]
    [InlineData("//host.example/<foo\"S3CR3T>", "//[HOST-1]/<redacted>")]
    [InlineData("magnet:?xt=urn:btih:fixture\"S3CR3T", "magnet:?[redacted]")]
    [InlineData("https://host.example/<foo\nS3CR3T>", "https://[HOST-1]/<redacted>")]
    [InlineData("https://host.example/<foo\nS3CR3T\nMORE>", "https://[HOST-1]/<redacted>")]
    [InlineData("https://[S3CR3T\nHOST]:8080/api\nnext", "https://[HOST-1]:8080/api\nnext")]
    public async Task DownloadLogs_HandlesUriSubdelimitersWithoutExposingCredentials(string raw, string expected)
    {
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Theory]
    [InlineData("?token=x<S3CR3T>", "?token=[redacted]")]
    [InlineData("?token=x<S3CR3T", "?token=[redacted]")]
    [InlineData("?token=x\"S3CR3T\"", "?token=[redacted]")]
    [InlineData("Host=<S3CR3T>", "Host=[HOST-1]")]
    [InlineData("Host=< S3CR3T", "Host=[HOST-1]")]
    [InlineData("Failed to resolve host <S3CR3T>", "Failed to resolve host [HOST-1]")]
    [InlineData("Failed to resolve host < S3CR3T", "Failed to resolve host [HOST-1]")]
    [InlineData("<redacted>/S3CR3T", "<redacted>")]
    [InlineData("next line <redacted>/S3CR3T", "next line <redacted>")]
    [InlineData("<S3CR3T>", "<redacted>")]
    [InlineData("<foo\"S3CR3T>", "<redacted>")]
    [InlineData("<redacted>?token=S3CR3T", "<redacted>?[redacted]")]
    [InlineData("<redacted>, next", "<redacted>, next")]
    [InlineData("\"<redacted>/S3CR3T\"", "\"<redacted>\"")]
    public async Task DownloadLogs_RedactsMalformedNonUrlCredentialContexts(string raw, string expected)
    {
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Fact]
    public async Task DownloadLogs_RedactsPercentEncodedCredentialQueryNames()
    {
        const string raw = "?%61uth=fixture-auth&api%6bey=fixture-key&X%2DApi%2DKey=fixture-header" +
            "&%41%50%49%5f%4b%45%59=fixture-uppercase&access%5Ftoken=fixture-access" +
            "&%73%69%67%6E%61%74%75%72%65=fixture-signature&ordinary=visible" +
            "&ordinary%5Fname=indexer.local https://indexer.local/api";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("?%61uth=[redacted]&api%6bey=[redacted]&X%2DApi%2DKey=[redacted]" +
            "&%41%50%49%5f%4b%45%59=[redacted]&access%5Ftoken=[redacted]" +
            "&%73%69%67%6E%61%74%75%72%65=[redacted]&ordinary=visible" +
            "&ordinary%5Fname=[HOST-1] https://[HOST-1]/api", exported);
    }

    [Fact]
    public async Task DownloadLogs_RedactsExtendedCredentialForms()
    {
        const string raw =
            "?%2561uth=fixture-double-auth&ok=visible\n" +
            "//user:fixture-protocol-password@historic.invalid/api?token=fixture-protocol-token\n" +
            "?pwd=fixture-pwd&passwd=fixture-passwd&access_key=fixture-access-key&secret_key=fixture-secret-key&client_secret=fixture-client-secret&mam_id=fixture-mam&auth_token=fixture-auth-token\n" +
            "?foo=visible;token=fixture-semicolon-token;apikey=fixture-semicolon-key";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(
            "?%2561uth=[redacted]&ok=visible\n" +
            "//[HOST-1]/api?[redacted]\n" +
            "?pwd=[redacted]&passwd=[redacted]&access_key=[redacted]&secret_key=[redacted]&client_secret=[redacted]&mam_id=[redacted]&auth_token=[redacted]\n" +
            "?foo=visible;token=[redacted];apikey=[redacted]", exported);
    }

    [Fact]
    public async Task DownloadLogs_PreservesWrappingDelimitersAroundUrls()
    {
        const string raw =
            "`https://indexer.local/api?token=fixture-backtick` " +
            "[https://indexer.local/api?token=fixture-bracket] " +
            "Connecting (https://indexer.local:8080/api?token=fixture-paren).";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(
            "`https://[HOST-1]/api?[redacted]` " +
            "[https://[HOST-1]/api?[redacted]] " +
            "Connecting (https://[HOST-1]:8080/api?[redacted]).", exported);
    }

    [Theory]
    [InlineData("?ma_password=S3CR3T&ok=1", "?ma_password=[redacted]&ok=1")]
    [InlineData("?api_token=S3CR3T&ok=1", "?api_token=[redacted]&ok=1")]
    [InlineData("?oauth_token=S3CR3T&ok=1", "?oauth_token=[redacted]&ok=1")]
    [InlineData("?torrent_pass=S3CR3T&ok=1", "?torrent_pass=[redacted]&ok=1")]
    [InlineData("?tracker_passkey=S3CR3T&ok=1", "?tracker_passkey=[redacted]&ok=1")]
    [InlineData("?auth_key=S3CR3T&ok=1", "?auth_key=[redacted]&ok=1")]
    [InlineData("?private_key=S3CR3T&ok=1", "?private_key=[redacted]&ok=1")]
    [InlineData("?passphrase=S3CR3T&ok=1", "?passphrase=[redacted]&ok=1")]
    [InlineData("?bearer=S3CR3T&ok=1", "?bearer=[redacted]&ok=1")]
    [InlineData("?jwt=S3CR3T&ok=1", "?jwt=[redacted]&ok=1")]
    [InlineData("?secret_token=S3CR3T&ok=1", "?secret_token=[redacted]&ok=1")]
    [InlineData("?x-api-token=S3CR3T&ok=1", "?x-api-token=[redacted]&ok=1")]
    [InlineData("?HTTP_PASSWORD=S3CR3T&ok=1", "?HTTP_PASSWORD=[redacted]&ok=1")]
    [InlineData("?token =S3CR3T&ok=1", "?token =[redacted]&ok=1")]
    [InlineData("?token= S3CR3T&ok=1", "?token=[redacted]&ok=1")]
    public async Task DownloadLogs_RedactsExtendedQueryCredentialsAndSpacedEquals(string raw,
        string expected)
    {
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Theory]
    [InlineData("token=S3CR3T&ok=1", "token=[redacted]&ok=1")]
    [InlineData("password=S3CR3T ok=1", "password=[redacted] ok=1")]
    [InlineData("api_key=S3CR3T ok=1", "api_key=[redacted] ok=1")]
    [InlineData("#token=S3CR3T", "#token=[redacted]")]
    [InlineData(",token=S3CR3T", ",token=[redacted]")]
    [InlineData(":token=S3CR3T", ":token=[redacted]")]
    [InlineData("/token=S3CR3T", "/token=[redacted]")]
    [InlineData("x-api-key: S3CR3T", "x-api-key: [redacted]")]
    [InlineData("X-Api-Key: S3CR3T", "X-Api-Key: [redacted]")]
    [InlineData("Authorization: Bearer S3CR3T", "Authorization: [redacted]")]
    [InlineData("Cookie: session=S3CR3T", "Cookie: [redacted]")]
    [InlineData("Authorization: \"Bearer S3CR3T\"", "Authorization: \"[redacted]\"")]
    [InlineData("\"apiKey\":\"S3CR3T\"", "\"apiKey\":\"[redacted]\"")]
    [InlineData("\"api_key\": \"S3CR3T\"", "\"api_key\": \"[redacted]\"")]
    [InlineData("\"password\":\"S3CR3T\"", "\"password\":\"[redacted]\"")]
    [InlineData("\"token\":\"S3CR3T\"", "\"token\":\"[redacted]\"")]
    [InlineData("\"apiKey\":'S3CR3T'", "\"apiKey\":'[redacted]'")]
    [InlineData("\"apiKey\":S3CR3T", "\"apiKey\":[redacted]")]
    [InlineData("--token=S3CR3T", "--token=[redacted]")]
    [InlineData("--password=S3CR3T --api-key=S3CR3T2", "--password=[redacted] --api-key=[redacted]")]
    [InlineData("Set-Cookie: session=S3CR3T", "Set-Cookie: [redacted]")]
    [InlineData("Proxy-Authorization: Basic S3CR3T", "Proxy-Authorization: [redacted]")]
    [InlineData("{\"credentials\":[\"S3CR3T\"]}", "{\"credentials\":[redacted]}")]
    [InlineData("{\"auth\":{\"token\":\"S3CR3T\"},\"ok\":true}", "{\"auth\":[redacted],\"ok\":true}")]
    [InlineData("{\"token\":\"a\\\"b\"}", "{\"token\":\"[redacted]\"}")]
    [InlineData("Host=\"S3CR3T\"", "Host=[HOST-1]")]
    [InlineData("Host='S3CR3T'", "Host=[HOST-1]")]
    [InlineData("Host=`S3CR3T`", "Host=[HOST-1]")]
    [InlineData("Host=(S3CR3T)", "Host=[HOST-1]")]
    [InlineData("Host=[S3CR3T]", "Host=[HOST-1]")]
    [InlineData("Host={S3CR3T}", "Host=[HOST-1]")]
    [InlineData("Host = \"S3CR3T\"", "Host = [HOST-1]")]
    [InlineData("Host: \"S3CR3T\"", "Host: [HOST-1]")]
    [InlineData("Host: \"S3CR3T\", next", "Host: [HOST-1], next")]
    [InlineData("RemoteIpAddress='S3CR3T'", "RemoteIpAddress=[HOST-1]")]
    [InlineData("ServerName=\"S3CR3T\"", "ServerName=[HOST-1]")]
    [InlineData("Failed to resolve host \"S3CR3T\"", "Failed to resolve host [HOST-1]")]
    [InlineData("Failed to resolve host 'S3CR3T'", "Failed to resolve host [HOST-1]")]
    [InlineData("Failed to resolve host: \"S3CR3T\"", "Failed to resolve host: [HOST-1]")]
    [InlineData("Unable to resolve host \"S3CR3T\"", "Unable to resolve host [HOST-1]")]
    [InlineData("Could not resolve host 'S3CR3T'", "Could not resolve host [HOST-1]")]
    [InlineData("http:/host.example/S3CR3T", "http:/[HOST-1]/<redacted>")]
    [InlineData("http:\\\\host.example\\S3CR3T", "http:\\\\[HOST-1]/<redacted>")]
    [InlineData("日志https://host.example/S3CR3T", "日志https://[HOST-1]/<redacted>")]
    [InlineData("éhttps://host.example/S3CR3T", "éhttps://[HOST-1]/<redacted>")]
    [InlineData("_https://host.example/S3CR3T", "_https://[HOST-1]/<redacted>")]
    [InlineData("x//host.example/S3CR3T", "x//[HOST-1]/<redacted>")]
    [InlineData("getaddrinfo failed for host S3CR3T", "getaddrinfo failed for host [HOST-1]")]
    public async Task DownloadLogs_RedactsCredentialAssignmentsHeadersQuotedHostsAndMalformedSchemes(
        string raw, string expected)
    {
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Theory]
    [InlineData("password=\"prefix S3CR3T\" next=1", "password=\"[redacted]\" next=1")]
    [InlineData("password='prefix S3CR3T' next=1", "password='[redacted]' next=1")]
    [InlineData("password=\"prefix&S3CR3T\"", "password=\"[redacted]\"")]
    [InlineData("password=\"prefix \\\"S3CR3T\\\" tail\" next=1", "password=\"[redacted]\" next=1")]
    [InlineData("--password=\"prefix S3CR3T\" next=1", "--password=\"[redacted]\" next=1")]
    [InlineData("password=\"prefix S3CR3T\"&ok=visible", "password=\"[redacted]\"&ok=visible")]
    [InlineData("{\"password\":\n\"S3CR3T\"}", "{\"password\":\n\"[redacted]\"}")]
    [InlineData("{\"password\"\n: \"S3CR3T\"}", "{\"password\"\n: \"[redacted]\"}")]
    [InlineData("{\"password\"\n:\n\"S3CR3T\"}", "{\"password\"\n:\n\"[redacted]\"}")]
    [InlineData("{\"password\"\r\n :\t \"S3CR3T\",\"ok\":true}", "{\"password\"\r\n :\t \"[redacted]\",\"ok\":true}")]
    [InlineData("{\"pass\\u0077ord\":\"S3CR3T\"}", "{\"pass\\u0077ord\":\"[redacted]\"}")]
    [InlineData("{\"\\u0070assword\":\"S3CR3T\"}", "{\"\\u0070assword\":\"[redacted]\"}")]
    [InlineData("{\"api\\u005fkey\":\"S3CR3T\"}", "{\"api\\u005fkey\":\"[redacted]\"}")]
    [InlineData("{\"\\u0050ASSWORD\":\"S3CR3T\"}", "{\"\\u0050ASSWORD\":\"[redacted]\"}")]
    [InlineData("{\"password\":'S3CR3T'}", "{\"password\":'[redacted]'}")]
    [InlineData("{\"password\":\"a\\\"b\"}", "{\"password\":\"[redacted]\"}")]
    [InlineData("'password':'S3CR3T'", "'password':'[redacted]'")]
    [InlineData("'api_key': 'S3CR3T'", "'api_key': '[redacted]'")]
    [InlineData("'pass\\u0077ord':'S3CR3T'", "'pass\\u0077ord':'[redacted]'")]
    public async Task DownloadLogs_RedactsQuotedCredentialValuesAndJsonWhitespaceOrEscapes(
        string raw, string expected)
    {
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Theory]
    [InlineData('"')]
    [InlineData('\'')]
    public async Task DownloadLogs_RedactsLongQuotedAssignmentValueAcrossBufferBoundaries(char quote)
    {
        var raw = "password=" + quote + "prefix " + new string('x', 64 * 1024) + "S3CR3T" + quote + " next=1";
        var expected = "password=" + quote + "[redacted]" + quote + " next=1";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Fact]
    public async Task DownloadLogs_RedactsJsonCredentialAcrossBufferBoundaryWhitespace()
    {
        var gap = new string(' ', 64 * 1024);
        var raw = "{\"password\"" + gap + ": \"S3CR3T\"}";
        var expected = "{\"password\"" + gap + ": \"[redacted]\"}";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Fact]
    public async Task DownloadLogs_ScansAfterLongUnbrokenTextWithoutBufferingWholeLine()
    {
        var longRun = new string('x', 256 * 1024);
        var raw = "[DBG] " + longRun + " https://indexer.local/api?token=fixture-long-token\n";
        var expected = "[DBG] " + longRun + " https://[HOST-1]/api?[redacted]\n";
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal(expected, exported);
    }

    [Theory]
    [InlineData(1, "<redacted>")]
    [InlineData(5, "<redacted>")]
    [InlineData(9, "<redacted>")]
    [InlineData(1, "<REDACTED>")]
    [InlineData(5, "<Redacted>")]
    [InlineData(9, "<REDACTED>")]
    public async Task DownloadLogs_ConsumesSplitPlaceholderInLongUrl(int split, string placeholder)
    {
        const string prefix = "https://host.example/";
        var padding = new string('x', 64 * 1024 - prefix.Length - split);
        var input = new SnapshotFixture(prefix + padding + placeholder + "/fixture-secret next");
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("https://[HOST-1]/<redacted> next", exported);
    }

    [Fact]
    public async Task DownloadLogs_StreamsAcrossByteBoundariesAndPreservesExactFormatting()
    {
        const string header = "\uFEFFearly.example.com connection failed\r\n";
        var padding = new string('x', 64 * 1024 - Encoding.UTF8.GetByteCount(header) - 1);
        var raw = header + padding + "é\nDestination=http://early.example.com:8080/api\r\nDestination=http://second.local:6789/api";
        var expected = raw.Replace("early.example.com", "[HOST-1]", StringComparison.Ordinal)
            .Replace("second.local", "[HOST-2]", StringComparison.Ordinal);
        var input = new SnapshotFixture(raw);
        using var output = new MemoryStream();
        var (controller, fs) = CreateStreamingController(input, output);

        var result = Assert.IsType<FileStreamResult>(await controller.DownloadLogs());
        Assert.Same(output, result.FileStream);
        Assert.False(input.CanRead);
        Assert.True(output.CanRead);
        Assert.Equal(2L * Encoding.UTF8.GetByteCount(raw), input.BytesRead);
        Assert.InRange(input.LargestRead, 1, 64 * 1024);
        fs.Verify(f => f.ReadAllBytes(It.IsAny<string>()), Times.Never);
        await using (result.FileStream)
        {
            Assert.Equal(expected, Encoding.UTF8.GetString(output.ToArray()));
            Assert.Equal(0, output.Position);
        }
        Assert.False(output.CanRead);
    }

    [Fact]
    public async Task DownloadLogs_IgnoresAppendAfterSnapshotLengthIsCaptured()
    {
        const string original = "Destination=http://first.local:8080/api\r\n";
        var input = new SnapshotFixture(original, stream =>
        {
            stream.Position = stream.Length;
            stream.Write(Encoding.UTF8.GetBytes("Destination=http://later.local:9091/api\n"));
        });
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var exported = Encoding.UTF8.GetString(await ReadExportAsync(controller));
        Assert.Equal("Destination=http://[HOST-1]:8080/api\r\n", exported);
        Assert.Equal(2L * Encoding.UTF8.GetByteCount(original), input.BytesRead);
        Assert.False(input.CanRead);
        Assert.False(output.CanRead);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DownloadLogs_ChangedOrTruncatedSnapshotFailsClosedAndDisposesStagingStream(bool truncate)
    {
        const string original = "Destination=http://first.local/api diagnostic=before\n";
        var input = new SnapshotFixture(original, stream =>
        {
            if (truncate) stream.SetLength(stream.Length - 1);
            else
            {
                stream.Position = 0;
                stream.Write(Encoding.UTF8.GetBytes(original.Replace("before", "after!", StringComparison.Ordinal)));
            }
        });
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);

        var result = Assert.IsType<ObjectResult>(await controller.DownloadLogs());
        Assert.Equal(500, result.StatusCode);
        Assert.False(input.CanRead);
        Assert.False(output.CanRead);
    }

    [Fact]
    public async Task DownloadLogs_CancellationDisposesInputAndStagingStream()
    {
        var input = new SnapshotFixture("http://first.local/api");
        using var output = new MemoryStream();
        var (controller, _) = CreateStreamingController(input, output);
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => controller.DownloadLogs(cancellation.Token));
        Assert.False(input.CanRead);
        Assert.False(output.CanRead);
    }

    [Fact]
    public async Task DownloadLogs_ProductionTemporaryFileIsDeletedWhenResultIsDisposed()
    {
        var service = new Mock<ISystemService>();
        var path = Path.GetTempFileName();
        try
        {
            await File.WriteAllTextAsync(path, "Destination=http://local-fixture:8080/api\n");
            service.Setup(s => s.GetLogFilePath()).Returns(path);
            var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
                Mock.Of<ILogger<SystemController>>(), new LocalFileSystem());

            var result = Assert.IsType<FileStreamResult>(await controller.DownloadLogs());
            var stream = Assert.IsType<FileStream>(result.FileStream);
            var tempPath = stream.Name;
            await using (stream)
            {
                Assert.NotEqual(path, tempPath);
                using var reader = new StreamReader(stream, leaveOpen: true);
                Assert.Equal("Destination=http://[HOST-1]:8080/api\n", await reader.ReadToEndAsync());
            }
            Assert.False(File.Exists(tempPath));
            Assert.Equal("Destination=http://local-fixture:8080/api\n", await File.ReadAllTextAsync(path));
        }
        finally
        {
            File.Delete(path);
        }
    }

    private static (SystemController Controller, Mock<IFileSystem> FileSystem) CreateStreamingController(Stream input, Stream output)
    {
        var service = new Mock<ISystemService>();
        const string path = "listenarr-current.log";
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        var fs = CreateFileSystem();
        fs.Setup(f => f.FileExists(path)).Returns(true);
        fs.Setup(f => f.OpenSharedRead(path)).Returns(input);
        fs.Setup(f => f.CreateTemporaryStream()).Returns(output);
        return (new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object), fs);
    }

    private sealed class SnapshotFixture : MemoryStream
    {
        private readonly Action<MemoryStream>? _onRewind;
        private bool _rewound;
        internal long BytesRead { get; private set; }
        internal int LargestRead { get; private set; }

        internal SnapshotFixture(string raw, Action<MemoryStream>? onRewind = null)
        {
            Write(Encoding.UTF8.GetBytes(raw));
            base.Position = 0;
            _onRewind = onRewind;
        }

        public override long Position
        {
            get => base.Position;
            set
            {
                if (value == 0 && base.Position > 0 && !_rewound)
                {
                    _rewound = true;
                    _onRewind?.Invoke(this);
                }
                base.Position = value;
            }
        }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            LargestRead = Math.Max(LargestRead, buffer.Length);
            int count = await base.ReadAsync(buffer, cancellationToken);
            BytesRead += count;
            return count;
        }
    }
    private static Mock<IFileSystem> CreateFileSystem()
    {
        var fs = new Mock<IFileSystem>();
        fs.Setup(f => f.CreateTemporaryStream()).Returns(() => new MemoryStream());
        return fs;
    }

    private static async Task<byte[]> ReadExportAsync(SystemController controller)
    {
        var result = Assert.IsType<FileStreamResult>(await controller.DownloadLogs());
        Assert.Equal("text/plain", result.ContentType);
        await using var input = result.FileStream;
        using var output = new MemoryStream();
        await input.CopyToAsync(output);
        return output.ToArray();
    }
}
