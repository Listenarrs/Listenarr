using Listenarr.Api.Middleware;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http;

namespace Listenarr.Tests.Features.Api.Middleware;

[Trait("Name", "AntiforgeryValidationMiddlewareTests")]
[Trait("Category", "Middleware")]
public sealed class AntiforgeryValidationMiddlewareTests : BaseTests
{
    [Theory]
    [InlineData("shortHdr", "shortCk")]
    [InlineData("header-private-token", "cookie-private-token")]
    public async Task FailedValidation_OmitsTokenFragmentsAndException(string header, string cookie)
    {
        var logger = new CredentialLogRecorder<AntiforgeryValidationMiddleware>();
        var antiforgery = new Mock<IAntiforgery>();
        antiforgery.Setup(service => service.ValidateRequestAsync(It.IsAny<HttpContext>()))
            .ThrowsAsync(new AntiforgeryValidationException($"Invalid token: {header}"));
        using var services = new ServiceCollection().BuildServiceProvider();
        var context = new DefaultHttpContext { RequestServices = services };
        context.Request.Method = "POST";
        context.Request.Path = "/api/v1.0/configuration/settings";
        context.Request.Headers["X-XSRF-TOKEN"] = header;
        context.Request.Headers.Cookie = $".AspNetCore.Antiforgery.test={cookie}";
        context.Response.Body = new MemoryStream();
        var called = false;
        var middleware = new AntiforgeryValidationMiddleware(_ =>
        {
            called = true;
            return Task.CompletedTask;
        }, antiforgery.Object, logger);

        await middleware.InvokeAsync(context);

        Assert.False(called);
        Assert.Equal(StatusCodes.Status400BadRequest, context.Response.StatusCode);
        logger.AssertNoCredentials(header, cookie, header[..Math.Min(8, header.Length)],
            cookie[..Math.Min(8, cookie.Length)]);
        Assert.Contains(logger.Lines, line => line.Contains("Antiforgery validation failed", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("shortCk")]
    [InlineData("cookie-private-token")]
    public void TokenIssuance_OmitsCookieValuesAndFragments(string cookie)
    {
        var logger = new CredentialLogRecorder<Listenarr.Api.Features.Identity.AntiforgeryController>();
        var antiforgery = new Mock<IAntiforgery>();
        antiforgery.Setup(service => service.GetAndStoreTokens(It.IsAny<HttpContext>()))
            .Returns(new AntiforgeryTokenSet("issued-token", "issued-cookie", "csrf", "X-XSRF-TOKEN"));
        var context = new DefaultHttpContext();
        context.Request.Headers.Cookie = $".AspNetCore.Antiforgery.test={cookie}";
        var controller = new Listenarr.Api.Features.Identity.AntiforgeryController(antiforgery.Object, logger)
        {
            ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = context }
        };

        var response = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(controller.GetToken());
        Assert.Contains("issued-token", System.Text.Json.JsonSerializer.Serialize(response.Value));
        logger.AssertNoCredentials(cookie, cookie[..Math.Min(8, cookie.Length)], "issued-token", "issued-cookie");
        Assert.Contains(logger.Lines, line => line.Contains("Issuing antiforgery token", StringComparison.Ordinal));
    }
}
