/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Net;
using System.Security.Claims;
using System.Text.Json;
using Listenarr.Api.Features.Plugins;
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Hosting;

namespace Listenarr.Tests.Features.Api.Features.Plugins;

[Trait("Name", "PluginsControllerTests")]
[Trait("Category", "Plugins")]
public sealed class PluginsControllerTests : BaseTests, IClassFixture<ListenarrWebApplicationFactory>
{
    private readonly ListenarrWebApplicationFactory _factory;

    public PluginsControllerTests(ListenarrWebApplicationFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task Uninstall_StopsOnlyAfterTheCommittedResponseCompletes()
    {
        // Given
        var store = new Mock<IPluginStore>(MockBehavior.Strict);
        store.Setup(s => s.UninstallAsync("demo", default)).Returns(Task.CompletedTask);
        Init(s => s.WithSingleton(store.Object));
        var lifetime = new Mock<IHostApplicationLifetime>();
        var response = new Mock<IHttpResponseFeature>();
        Func<Task>? complete = null;
        response.Setup(r => r.OnCompleted(It.IsAny<Func<object, Task>>(), It.IsAny<object>()))
            .Callback((Func<object, Task> callback, object state) => complete = () => callback(state));
        var context = new DefaultHttpContext();
        context.Features.Set(response.Object);
        var controller = new PluginsController(_provider.GetRequiredService<PluginManager>(), lifetime.Object)
        {
            ControllerContext = new ControllerContext { HttpContext = context }
        };

        // When / Then
        await Assert.ThrowsAsync<PluginException>(() => controller.Uninstall("../invalid", default));
        Assert.Null(complete);
        Assert.IsType<OkObjectResult>(await controller.Uninstall("demo", default));
        lifetime.Verify(l => l.StopApplication(), Times.Never);
        Assert.NotNull(complete);
        await complete();
        lifetime.Verify(l => l.StopApplication(), Times.Once);
    }

    [Fact]
    public async Task Management_RejectsAnonymousCallersEvenIfAuthIsDisabled()
    {
        // Given
        using var client = _factory.CreateClient();

        // When / Then
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/v1/plugins")).StatusCode);
        using var response = await client.GetAsync("/plugins/manifest");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.Contains("X-Listenarr-Instance"));
        Assert.Equal("[]", await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Management_RequiresAdministratorSessionAndCsrf()
    {
        // Given
        var sessions = new Mock<ISessionService>();
        sessions.Setup(s => s.GetSessionUserAsync(It.IsAny<string>())).ReturnsAsync((string identity) =>
            new ClaimsPrincipal(new ClaimsIdentity(
                identity == "user" ? [] : [new Claim(ClaimTypes.Role, "Administrator")],
                identity == "machine" ? "ApiKey" : "Session")));
        var config = new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "true" });
        var store = new Mock<IPluginStore>(MockBehavior.Strict);
        store.Setup(s => s.GetRepositoriesAsync(It.IsAny<CancellationToken>()))
            .ThrowsAsync(new PluginException("Cannot read the plugin repository list."));
        store.Setup(s => s.GetInstalledAsync(It.IsAny<CancellationToken>()))
            .ReturnsAsync([new InstalledPlugin("demo", "Demo", "1.0.0")]);
        using var factory = _factory.WithWebHostBuilder(builder => builder.ConfigureServices(services =>
        {
            services.AddSingleton<IStartupConfigService>(config);
            services.AddSingleton(sessions.Object);
            services.AddSingleton(store.Object);
            services.AddSingleton(new Mock<IPluginRepositoryClient>(MockBehavior.Strict).Object);
        }));
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });

        // When / Then
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/v1/plugins")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/plugins/manifest")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await SendAsync("user", "/api/v1/plugins")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await SendAsync("machine", "/api/v1/plugins")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await SendAsync("user", "/plugins/manifest")).StatusCode);
        using var local = await SendAsync("admin", "/api/v1/plugins?installedOnly=true");
        Assert.Equal(HttpStatusCode.OK, local.StatusCode);
        using var inventory = JsonDocument.Parse(await local.Content.ReadAsStringAsync());
        Assert.Equal("demo", Assert.Single(inventory.RootElement.EnumerateArray()).GetProperty("id").GetString());
        store.Verify(s => s.GetRepositoriesAsync(It.IsAny<CancellationToken>()), Times.Never);
        using var plugins = await SendAsync("admin", "/api/v1/plugins");
        Assert.Equal(HttpStatusCode.OK, plugins.StatusCode);
        using var installed = JsonDocument.Parse(await plugins.Content.ReadAsStringAsync());
        Assert.Equal("demo", Assert.Single(installed.RootElement.EnumerateArray()).GetProperty("id").GetString());
        using var repositories = await SendAsync("admin", "/api/v1/plugins/repositories");
        Assert.Equal(HttpStatusCode.BadRequest, repositories.StatusCode);
        using var error = JsonDocument.Parse(await repositories.Content.ReadAsStringAsync());
        Assert.Equal("plugin_validation", error.RootElement.GetProperty("code").GetString());
        Assert.Equal("Cannot read the plugin repository list.", error.RootElement.GetProperty("message").GetString());
        Assert.Equal(HttpStatusCode.BadRequest,
            (await SendAsync("admin", "/api/v1/plugins/demo", HttpMethod.Delete)).StatusCode);
        using var me = await SendAsync("admin", "/api/v1/account/me");
        using var json = JsonDocument.Parse(await me.Content.ReadAsStringAsync());
        Assert.True(json.RootElement.GetProperty("canManagePlugins").GetBoolean());

        async Task<HttpResponseMessage> SendAsync(string identity, string path, HttpMethod? method = null)
        {
            using var request = new HttpRequestMessage(method ?? HttpMethod.Get, path);
            request.Headers.Add("Cookie", $"listenarr_session={identity}");
            return await client.SendAsync(request);
        }
    }
}
