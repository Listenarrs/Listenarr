using Listenarr.Domain.SystemDiagnostics;
using Microsoft.AspNetCore.Mvc;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Api.Features.SystemDiagnostics;

[Trait("Name", "SystemLogExportTests")]
[Trait("Category", "Api")]
public sealed class SystemLogExportTests : BaseTests
{
    [Fact]
    public void DownloadLogs_PreservesStoredLogBytes()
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
