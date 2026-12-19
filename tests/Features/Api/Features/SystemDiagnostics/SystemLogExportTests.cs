using Listenarr.Domain.SystemDiagnostics;
using Microsoft.AspNetCore.Mvc;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.SystemDiagnostics;

[Trait("Name", "SystemLogExportTests")]
[Trait("Category", "Api")]
public sealed class SystemLogExportTests : BaseTests
{
    [Fact]
    public void DownloadLogs_PreservesStoredLogBytesWithoutAddresses()
    {
        var service = new Mock<ISystemService>();
        var fs = new Mock<IFileSystem>();
        const string path = "listenarr-current.log";
        var bytes = System.Text.Encoding.UTF8.GetBytes("[DBG] HTTP Pipeline completed Status=200 DurationMs=12\n[INF] historical entry\n");
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        fs.Setup(s => s.FileExists(path)).Returns(true);
        fs.Setup(s => s.ReadAllBytes(path)).Returns(bytes);
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var result = Assert.IsType<FileContentResult>(controller.DownloadLogs());
        Assert.Equal(bytes, result.FileContents);
        Assert.Equal("text/plain", result.ContentType);
    }

    [Fact]
    public void ViewerAndFallbackExport_RetainSafeDiagnosticDetails()
    {
        var service = new Mock<ISystemService>();
        var fs = new Mock<IFileSystem>();
        var entries = new List<LogEntry>
        {
            new() { Timestamp = DateTime.UtcNow, Level = "Debug", Message = "HTTP Pipeline completed Status=200 DurationMs=12", Source = "HTTP" }
        };
        service.Setup(s => s.GetLogFilePath()).Returns("missing.log");
        service.Setup(s => s.GetRecentLogs(It.IsAny<int>())).Returns(entries);
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        Assert.Equal(entries, Assert.IsType<OkObjectResult>(controller.GetLogs().Result).Value);
        var result = Assert.IsType<FileContentResult>(controller.DownloadLogs());
        Assert.Contains(entries[0].Message, System.Text.Encoding.UTF8.GetString(result.FileContents));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void DownloadLogs_AnonymizesAddressesConsistentlyWithoutChangingViewerOrStoredLogs(bool storedFile)
    {
        const string raw = """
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
        var fs = new Mock<IFileSystem>();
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
        fs.Setup(s => s.ReadAllBytes(path)).Returns(bytes);
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var exported = System.Text.Encoding.UTF8.GetString(
            Assert.IsType<FileContentResult>(controller.DownloadLogs()).FileContents);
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
        Assert.Contains("http://Media-Server.local:8080/json", viewed[0].Message);
    }

    [Fact]
    public void DownloadLogs_RetainsAliasesAcrossLargeLogChunks()
    {
        const string first = "Destination=http://first.local:8080/api\n";
        const string last = "Destination=http://second.local:6789/api\nDestination=http://first.local:9091/api\n";
        var raw = first + string.Concat(Enumerable.Repeat("Ordinary log message without a network address\n", 12000)) + last;
        var service = new Mock<ISystemService>();
        var fs = new Mock<IFileSystem>();
        const string path = "listenarr-current.log";
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        fs.Setup(s => s.FileExists(path)).Returns(true);
        fs.Setup(s => s.ReadAllBytes(path)).Returns(System.Text.Encoding.UTF8.GetBytes(raw));
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var exported = System.Text.Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(controller.DownloadLogs()).FileContents);
        Assert.StartsWith("Destination=http://[HOST-1]:8080/api\n", exported);
        Assert.EndsWith("Destination=http://[HOST-2]:6789/api\nDestination=http://[HOST-1]:9091/api\n", exported);
        Assert.DoesNotContain("first.local", exported);
        Assert.DoesNotContain("second.local", exported);
    }
    [Fact]
    public void DownloadLogs_StartsFreshAliasMapForEveryExport()
    {
        var service = new Mock<ISystemService>();
        var fs = new Mock<IFileSystem>();
        const string path = "listenarr-current.log";
        service.Setup(s => s.GetLogFilePath()).Returns(path);
        fs.Setup(s => s.FileExists(path)).Returns(true);
        fs.SetupSequence(s => s.ReadAllBytes(path))
            .Returns(System.Text.Encoding.UTF8.GetBytes("http://first.local/api http://second.local:8080/api"))
            .Returns(System.Text.Encoding.UTF8.GetBytes("http://second.local:8080/api http://first.local/api"));
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            Mock.Of<ILogger<SystemController>>(), fs.Object);

        var first = System.Text.Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(controller.DownloadLogs()).FileContents);
        var second = System.Text.Encoding.UTF8.GetString(Assert.IsType<FileContentResult>(controller.DownloadLogs()).FileContents);
        Assert.Equal("http://[HOST-1]/api http://[HOST-2]:8080/api", first);
        Assert.Equal("http://[HOST-1]:8080/api http://[HOST-2]/api", second);
    }
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void LogReadFailure_DoesNotExposeExceptionMessage(bool export)
    {
        const string secret = "synthetic-log-access-error-credential";
        var service = new Mock<ISystemService>();
        service.Setup(s => s.GetLogFilePath()).Throws(new IOException(secret));
        service.Setup(s => s.GetRecentLogs(It.IsAny<int>())).Throws(new IOException(secret));
        var logs = new CredentialLogRecorder<SystemController>();
        var controller = new SystemController(service.Object, Mock.Of<ISystemReadinessService>(),
            logs, Mock.Of<IFileSystem>());

        var result = export ? controller.DownloadLogs() : controller.GetLogs().Result;
        Assert.Equal(500, Assert.IsType<ObjectResult>(result).StatusCode);
        logs.AssertNoCredentials(secret);
        Assert.Contains(logs.Lines, line => line.Contains("IOException", StringComparison.Ordinal));
    }
}
