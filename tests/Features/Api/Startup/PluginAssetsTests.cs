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
using System.Text.Json;
using Listenarr.Api.Startup;
using Listenarr.Infrastructure.Plugins;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Listenarr.Tests.Mocks.Hosting;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;

namespace Listenarr.Tests.Features.Api.Startup;

[Trait("Name", "PluginAssetsTests")]
[Trait("Category", "Plugins")]
public sealed class PluginAssetsTests : BaseTests
{
    [Theory]
    [InlineData("")]
    [InlineData("/listenarr")]
    public async Task ManifestAndAssets_RespectPathBaseAndExposeOnlyTheStartupSnapshot(string pathBase)
    {
        // Given
        var root = FileService.GetTempPath();
        var directory = FileService.GetTempDirectory(Path.Join("plugins", "demo"));
        using var archive = new PluginPackageBuilder().WithEntry("ui/private.txt")
            .WithStyles("app.css").WithEntry("ui/app.css", "/* inert css */").Build();
        await PluginPackage.ExtractAsync(archive, directory, default);
        var snapshot = await PluginDiscovery.LoadAsync(root);
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root });
        builder.WebHost.UseTestServer();
        builder.Services.AddSingleton<IStartupConfigService>(
            new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "false" }));
        await using var app = builder.Build();
        if (pathBase.Length > 0)
        {
            app.UsePathBase(pathBase);
        }

        app.UseRouting();
        app.MapListenarrPluginAssets(snapshot.Frontends);
        await app.StartAsync();
        using var client = app.GetTestClient();
        await File.WriteAllTextAsync(Path.Join(directory, "ui", "app.js"), "/* next version */");

        // When
        using var response = await client.GetAsync($"{pathBase}/plugins/manifest");
        using var manifest = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var entry = Assert.Single(manifest.RootElement.EnumerateArray());
        var path = entry.GetProperty("frontend").GetString();
        var style = Assert.Single(entry.GetProperty("styles").EnumerateArray()).GetString();
        var instance = Assert.Single(response.Headers.GetValues("X-Listenarr-Instance"));
        var query = $"?v=1.0.0&instance={instance}";
        using var script = await client.GetAsync(path + query);
        using var css = await client.GetAsync(style + query);
        using var hidden = await client.GetAsync($"{pathBase}/plugins/demo/ui/private.txt{query}");

        // Then
        Assert.Equal($"{pathBase}/plugins/demo/ui/app.js", path);
        Assert.Equal(HttpStatusCode.OK, script.StatusCode);
        Assert.Equal("text/javascript", script.Content.Headers.ContentType?.MediaType);
        Assert.Equal("/* inert */", await script.Content.ReadAsStringAsync());
        Assert.True(script.Headers.CacheControl?.NoStore);
        Assert.Equal("text/css", css.Content.Headers.ContentType?.MediaType);
        Assert.Equal("/* inert css */", await css.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        foreach (var stale in new[] { "", "?v=1.0.0", "?v=1.0.0&instance=old", $"?v=0.9.0&instance={instance}",
                     $"{query}&instance=old", $"{query}&v=0.9.0" })
        {
            foreach (var asset in new[] { path, style })
            {
                using var conflict = await client.GetAsync(asset + stale);
                Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
                Assert.True(conflict.Headers.CacheControl?.NoStore);
                Assert.Empty(await conflict.Content.ReadAsByteArrayAsync());
            }
        }
    }
}
