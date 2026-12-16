/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
using System.Net;
using System.Text;
using Asp.Versioning.ApiExplorer;
using Listenarr.Tests.Mocks.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Listenarr.Tests.Features.Api.Middleware
{
    public class AuthenticationMiddlewareTests : IClassFixture<ListenarrWebApplicationFactory>
    {
        private readonly ListenarrWebApplicationFactory _factory;

        public AuthenticationMiddlewareTests(ListenarrWebApplicationFactory factory)
        {
            _factory = factory;
        }

        [Fact]
        public async Task ProtectedEndpoint_Returns401_WhenUnauthenticated_AndAuthRequired()
        {
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(sp =>
                    {
                        return new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "Enabled" });
                    });
                });
            });
            var apiBasePath = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

            var resp = await client.GetAsync($"{apiBasePath}/library");
            Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
        }

        [Fact]
        public async Task FullStartupConfig_Returns401_WhenUnauthenticated_AndAuthRequired()
        {
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(sp =>
                    {
                        return new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "Enabled" });
                    });
                });
            });
            var apiBasePath = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

            var resp = await client.GetAsync($"{apiBasePath}/configuration/startupconfig");
            Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
        }

        [Fact]
        public async Task Bootstrap_Returns200_WhenUnauthenticated_AndAuthRequired()
        {
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(sp =>
                    {
                        return new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "Enabled" });
                    });
                });
            });
            var apiBasePath = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

            var resp = await client.GetAsync($"{apiBasePath}/configuration/bootstrap");
            Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        }

        [Fact]
        public async Task GenerateInitialApiKey_Returns403_WhenUnauthenticated_AndAuthRequired()
        {
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(sp =>
                    {
                        return new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "Enabled" });
                    });
                });
            });
            var apiBasePath = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

            using var content = new StringContent("{}", Encoding.UTF8, "application/json");
            var resp = await client.PostAsync($"{apiBasePath}/configuration/apikey/generate-initial", content);
            Assert.Equal(HttpStatusCode.Forbidden, resp.StatusCode);
        }

        [Fact]
        public async Task ProwlarrPostIndexers_Returns401_WhenUnauthenticated_AndAuthRequired()
        {
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(sp =>
                    {
                        return new StartupConfigServiceMock(new StartupConfig { AuthenticationRequired = "Enabled" });
                    });
                });
            });
            var apiBasePath = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });

            using var content = new StringContent("[]", Encoding.UTF8, "application/json");
            var resp = await client.PostAsync($"{apiBasePath}/indexers", content);
            Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task LogEndpoints_RequireAuthenticationRegardlessOfPathCase(bool uppercase)
        {
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(new StartupConfigServiceMock(
                        new StartupConfig { AuthenticationRequired = "Enabled" }));
                });
            });
            var apiBase = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
            string Path(string path) => uppercase ? path.ToUpperInvariant() : path;

            using var recent = await client.GetAsync(Path(apiBase + "/system/logs"));
            using var export = await client.GetAsync(Path(apiBase + "/system/logs/download"));
            using var negotiateContent = new StringContent("");
            using var negotiate = await client.PostAsync(Path("/hubs/logs/negotiate") + "?negotiateVersion=1", negotiateContent);
            Assert.Equal(HttpStatusCode.Unauthorized, recent.StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, export.StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, negotiate.StatusCode);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task LogEndpoints_AllowConfiguredAccess(bool requireAuth)
        {
            const string key = "synthetic-log-access-test-key";
            using var factory = _factory.WithWebHostBuilder(builder =>
            {
                builder.ConfigureServices(services =>
                {
                    services.AddSingleton<IStartupConfigService>(new StartupConfigServiceMock(
                        new StartupConfig { AuthenticationRequired = requireAuth ? "Enabled" : "Disabled", ApiKey = key }));
                });
            });
            var apiBase = ResolveApiBasePath(factory.Services);
            using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false });
            if (requireAuth) client.DefaultRequestHeaders.Add("X-Api-Key", key);
            using var recent = await client.GetAsync((apiBase + "/system/logs").ToUpperInvariant());
            using var export = await client.GetAsync((apiBase + "/system/logs/download").ToUpperInvariant());
            using var negotiateContent = new StringContent("");
            using var negotiate = await client.PostAsync("/HUBS/LOGS/NEGOTIATE?negotiateVersion=1", negotiateContent);
            Assert.Equal(HttpStatusCode.OK, recent.StatusCode);
            Assert.Equal(HttpStatusCode.OK, export.StatusCode);
            Assert.Equal(HttpStatusCode.OK, negotiate.StatusCode);
        }

        private static string ResolveApiBasePath(IServiceProvider services)
        {
            using var scope = services.CreateScope();
            var provider = scope.ServiceProvider.GetService<IApiVersionDescriptionProvider>();
            var groupName = provider?.ApiVersionDescriptions.FirstOrDefault(d => !d.IsDeprecated)?.GroupName
                ?? provider?.ApiVersionDescriptions.FirstOrDefault()?.GroupName;

            return string.IsNullOrWhiteSpace(groupName) ? "/api/v1" : $"/api/{groupName}";
        }
    }
}
