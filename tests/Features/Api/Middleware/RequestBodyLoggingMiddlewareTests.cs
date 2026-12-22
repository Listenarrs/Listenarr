using Listenarr.Api.Middleware;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.AspNetCore.Routing.Patterns;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using System.Text;

namespace Listenarr.Tests.Features.Api.Middleware;

[Trait("Name", "RequestBodyLoggingMiddlewareTests")]
[Trait("Category", "Middleware")]
public sealed class RequestBodyLoggingMiddlewareTests : BaseTests
{
    [Fact]
    public async Task RouteTelemetry_UsesMatchedTemplateWithoutPathOrQueryValues()
    {
        var context = new DefaultHttpContext();
        context.Request.Path = "/api/v1/downloads/synthetic-path-secret";
        context.Request.QueryString = new QueryString("?apikey=synthetic-query-secret");
        context.SetEndpoint(new RouteEndpoint(_ => Task.CompletedTask,
            RoutePatternFactory.Parse("api/v{version:apiVersion}/downloads/{id}"),
            0, new EndpointMetadataCollection(), "Download endpoint"));
        var scope = new Dictionary<string, object?>();
        var logger = new Mock<ILogger<RequestTelemetryMiddleware>>();
        logger.Setup(x => x.BeginScope(It.IsAny<Dictionary<string, object?>>()))
            .Callback<Dictionary<string, object?>>(values => scope = values)
            .Returns(Mock.Of<IDisposable>());

        await new RequestRouteTelemetryMiddleware(_ => Task.CompletedTask, logger.Object).InvokeAsync(context);

        Assert.Equal("api/v{version:apiVersion}/downloads/{id}", scope["RequestRoute"]);
    }

    [Theory]
    [InlineData("Production", false)]
    [InlineData("Production", true)]
    [InlineData("Development", false)]
    public async Task InvokeAsync_OmitsCredentialsAndPreservesOriginalBody(string environment, bool enabled)
    {
        // No environment variable or credential registration is involved.
        const string body = """{"adminPassword":"private-admin-password","discordBotEnabled":false,"discordBotToken":"private-bot-token","webhooks":[{"isEnabled":false,"url":"https://custom.example/private-webhook-token"}]}""";
        foreach (var input in new[] { body, body[..80], "arbitrary form: password=private-admin-password" })
        {
            var logger = new CredentialLogRecorder<RequestBodyLoggingMiddleware>();
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Listenarr:EnableRequestBodyLogging"] = enabled.ToString()
            }).Build();
            var host = new Mock<IHostEnvironment>();
            host.SetupGet(h => h.EnvironmentName).Returns(environment);
            var context = new DefaultHttpContext();
            context.Request.Method = "POST";
            context.Request.ContentLength = Encoding.UTF8.GetByteCount(input);
            using var bodyStream = new MemoryStream(Encoding.UTF8.GetBytes(input));
            context.Request.Body = bodyStream;
            string? received = null;
            var calls = 0;
            var middleware = new RequestBodyLoggingMiddleware(async ctx =>
            {
                calls++;
                using var reader = new StreamReader(ctx.Request.Body, leaveOpen: true);
                received = await reader.ReadToEndAsync();
            }, logger, host.Object, config);
            await middleware.InvokeAsync(context);
            Assert.Equal(1, calls);
            Assert.Equal(input, received);
            if (enabled || environment == "Development")
                logger.AssertNoCredentials("private-admin-password", "private-bot-token", "private-webhook-token");
            else Assert.Empty(logger.Lines);
        }
    }

    [Fact]
    public async Task InvokeAsync_LeavesNonSeekableUnboundedStreamUntouched()
    {
        var stream = new Mock<Stream>(MockBehavior.Strict);
        var context = new DefaultHttpContext();
        context.Request.Method = "PATCH";
        context.Request.Body = stream.Object;
        var logger = new CredentialLogRecorder<RequestBodyLoggingMiddleware>();
        var host = Mock.Of<IHostEnvironment>(h => h.EnvironmentName == "Development");
        var called = false;
        var middleware = new RequestBodyLoggingMiddleware(ctx =>
        {
            Assert.Same(stream.Object, ctx.Request.Body);
            called = true;
            return Task.CompletedTask;
        }, logger, host, new ConfigurationBuilder().Build());
        await middleware.InvokeAsync(context);
        Assert.True(called);
        stream.VerifyNoOtherCalls();
        Assert.NotEmpty(logger.Lines);
    }
}
