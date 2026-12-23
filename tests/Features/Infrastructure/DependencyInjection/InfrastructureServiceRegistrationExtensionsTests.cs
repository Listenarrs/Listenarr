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
using Listenarr.Infrastructure.DependencyInjection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Http;
using Microsoft.Extensions.Options;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Infrastructure.DependencyInjection
{
    [Trait("Name", "InfrastructureServiceRegistrationExtensionsTests")]
    [Trait("Category", "ServiceCollection")]
    public class InfrastructureServiceRegistrationExtensionsTests : BaseTests
    {
        [Fact]
        public void AddListenarrInfrastructure_RegistersInfrastructureServices()
        {
            // Given
            var services = new ServiceCollection();
            services.AddLogging();
            services.Configure<ExternalRequestOptions>(options => options.TimeoutSeconds = 7);
            services.AddListenarrInfrastructure(contentRootPath: FileService.GetTempPath());

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IImageCacheService) &&
                    descriptor.ImplementationFactory != null &&
                    descriptor.Lifetime == ServiceLifetime.Singleton);

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IApplicationVersionService) &&
                    descriptor.ImplementationType == typeof(ApplicationVersionService) &&
                    descriptor.Lifetime == ServiceLifetime.Scoped);

            using var serviceProvider = services.BuildServiceProvider();
            var httpClientOptions = serviceProvider
                .GetRequiredService<IOptionsMonitor<HttpClientFactoryOptions>>()
                .Get(typeof(ImageCacheService).Name);

            Assert.NotEmpty(httpClientOptions.HttpMessageHandlerBuilderActions);

            // When
            var imageCache = Assert.IsType<ImageCacheService>(serviceProvider.GetRequiredService<IImageCacheService>());
            using var scope = serviceProvider.CreateScope();
            var scopedImageCache = scope.ServiceProvider.GetRequiredService<IImageCacheService>();
            using var client = serviceProvider.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(ImageCacheService));
            var handler = serviceProvider.GetRequiredService<IHttpMessageHandlerFactory>().CreateHandler(nameof(ImageCacheService));
            while (handler is DelegatingHandler delegating)
            {
                handler = delegating.InnerHandler!;
            }
            var transport = Assert.IsType<SocketsHttpHandler>(handler);

            // Then
            Assert.Same(imageCache, scopedImageCache);
            Assert.Equal(TimeSpan.FromSeconds(7), client.Timeout);
            Assert.False(transport.AllowAutoRedirect);
            Assert.False(transport.UseProxy);
            Assert.Equal(System.Net.DecompressionMethods.All, transport.AutomaticDecompression);
            Func<SocketsHttpConnectionContext, CancellationToken, ValueTask<Stream>> expectedConnector = ImageDownloadValidator.ConnectToValidatedAddressAsync;
            Assert.Equal(expectedConnector, transport.ConnectCallback);
        }

        [Fact]
        public void AddListenarrAppServices_RegistersMyAnonamouseConnectionTester()
        {
            var services = new ServiceCollection();

            services.AddListenarrAppServices(new ConfigurationManager());

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IMyAnonamouseConnectionTester) &&
                    descriptor.ImplementationType == typeof(MyAnonamouseConnectionTester) &&
                    descriptor.Lifetime == ServiceLifetime.Scoped);
        }

        [Fact]
        public void AddListenarrAppServices_RegistersTimeProviderForDownloadProcessingServices()
        {
            var services = new ServiceCollection();

            services.AddListenarrAppServices(new ConfigurationManager());

            Assert.Contains(
                services,
                descriptor => descriptor.ServiceType == typeof(TimeProvider));

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IFilesystemMutationCoordinator) &&
                    descriptor.ImplementationType == typeof(FilesystemMutationCoordinator) &&
                    descriptor.Lifetime == ServiceLifetime.Singleton);

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IRootFolderRelocationService) &&
                    descriptor.Lifetime == ServiceLifetime.Singleton);

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IMoveQueueService) &&
                    descriptor.Lifetime == ServiceLifetime.Singleton);

            Assert.Contains(
                services,
                descriptor =>
                    descriptor.ServiceType == typeof(IDownloadProcessingJobService) &&
                    descriptor.ImplementationType == typeof(DownloadProcessingJobService) &&
                    descriptor.Lifetime == ServiceLifetime.Scoped);
        }

        [Fact]
        public void DownloadProcessingJobService_ResolvesWithoutAdaptersOrHostedWorkers()
        {
            var services = new ServiceCollection();
            services.AddLogging();

            services.AddListenarrInfrastructure(options =>
                options.UseInMemoryDatabase(Guid.NewGuid().ToString()));
            services.AddListenarrAppServices(new ConfigurationManager());

            using var provider = services.BuildServiceProvider(validateScopes: true);
            using var scope = provider.CreateScope();

            var service = scope.ServiceProvider.GetRequiredService<IDownloadProcessingJobService>();

            Assert.NotNull(service);
        }
    }
}
