using Listenarr.Api.Plugins;
using Listenarr.Api.Startup;
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Infrastructure.DependencyInjection;
using Listenarr.Infrastructure.Plugins;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Mvc.ApplicationParts;
using Microsoft.AspNetCore.Mvc.Controllers;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;

using Listenarr.Tests.Common;
using Listenarr.Tests.Features.Application.Security.Redaction;
using System.Net;
using System.Net.Sockets;
using System.Reflection;

namespace Listenarr.Tests.Features.Api.Startup;

[Collection(ProcessEnvironmentCollection.Name)]
[Trait("Name", "ProductionCompositionValidationTests")]
[Trait("Category", "Api")]
public sealed class ProductionCompositionValidationTests : BaseTests
{
    [Fact]
    public void DevelopmentComposition_ValidatesCompleteProductionServiceGraph()
    {
        var contentRoot = CreateContentRoot();
        try
        {
            var builder = CreateDevelopmentBuilder(contentRoot);

            Type[] affectedSingletonServiceTypes =
            [
                typeof(TimeProvider),
                typeof(PluginManager),
                typeof(IPluginStore),
                typeof(IPluginRepositoryClient),
                typeof(IFilesystemMutationCoordinator),
                typeof(IDirectoryObjectIdentityResolver),
                typeof(IRootFolderStorageHealthResolver),
                typeof(LibraryDirectoryOwnershipBoundaryAuthorizer),
                typeof(IAudiobookOperationCoordinator),
                typeof(IAudiobookUpdatePublisher),
                typeof(IRootFolderRelocationService),
                typeof(IMoveCleanupBoundaryResolver),
                typeof(ILibraryDirectoryOwnershipStore),
                typeof(IAudiobookDeletionIntentProbe),
                typeof(IFileRegistrationRecoveryProbe),
                typeof(IFileRenameRecoveryProbe),
                typeof(IMoveQueueService),
                typeof(IMoveQueuePersistence),
                typeof(IMoveExecutionStore),
                typeof(IMoveScanHandoffStore),
                typeof(LibraryFilesystemReadiness),
                typeof(ILibraryFilesystemReadiness),
                typeof(ILibraryFilesystemMutationGate),
                typeof(IFileSystemSemanticsResolver),
                typeof(IFileSystem),
                typeof(IStartupConfigService),
                typeof(IFfmpegService),
                typeof(IScanQueueService),
                typeof(IUnmatchedScanQueueService),
                typeof(MoveScanHandoffRecoveryService),
                typeof(ScanJobProcessor),
                typeof(IScanJobProcessor),
                typeof(AudiobookContentMoveService),
                typeof(MoveJobProcessor),
                typeof(IMoveJobProcessor),
                typeof(UnmatchedScanProcessor),
                typeof(IUnmatchedScanProcessor),
                typeof(MetadataRescanService),
                typeof(DownloadProcessingJobProcessor),
                typeof(IDownloadImportProcessor),
                typeof(UnmatchedScanBackgroundService)
            ];
            foreach (var serviceType in affectedSingletonServiceTypes)
            {
                var descriptor = Assert.Single(
                    builder.Services,
                    candidate => candidate.ServiceType == serviceType);
                Assert.Equal(ServiceLifetime.Singleton, descriptor.Lifetime);
            }

            Type[] affectedScopedServiceTypes =
            [
                typeof(NotificationService),
                typeof(INotificationService),
                typeof(IAuthorMonitoringService),
                typeof(ISeriesMonitoringService),
                typeof(ILibraryAddService),
                typeof(IQualityProfileService),
                typeof(IQualityProfileRepository),
                typeof(DelugeRpcClient),
                typeof(DelugeConnectionTester),
                typeof(DelugeAddWorkflow),
                typeof(DelugeRemovalWorkflow),
                typeof(DelugeQueueFetchWorkflow),
                typeof(DelugeItemFetchWorkflow),
                typeof(DelugeImportItemResolver),
                typeof(IAudiobookDeletionCommitService),
                typeof(IAudiobookDeletionIntentStore),
                typeof(IAudiobookDeletionIntentReconciler),
                typeof(IFileRenameCommitStore),
                typeof(IVerifiedFileRenameTransactionCoordinator),
                typeof(IVerifiedFileRenameRecoveryService),
                typeof(CompatibilityFilePublicationRecoveryService),
                typeof(ICompatibilityFilePublicationRecoveryService),
                typeof(IFileRegistrationRecoveryService),
                typeof(IFileRenameRecoveryReconciler),
                typeof(IAudiobookFileIdentityReconciler),
                typeof(IAudiobookFilesystemDeleteService),
                typeof(IRenameService),
                typeof(IRootFolderStorageConfirmationService)
            ];
            foreach (var serviceType in affectedScopedServiceTypes)
            {
                var descriptor = Assert.Single(
                    builder.Services,
                    candidate => candidate.ServiceType == serviceType);
                Assert.Equal(ServiceLifetime.Scoped, descriptor.Lifetime);
            }

            Type[] affectedHostedServiceTypes =
            [
                typeof(LibraryFilesystemStartupReconciliationService),
                typeof(ScanBackgroundService),
                typeof(MoveBackgroundService),
                typeof(MetadataRescanService),
                typeof(AuthorMonitoringBackgroundService),
                typeof(SeriesMonitoringBackgroundService),
                typeof(DownloadProcessingJobProcessor),
                typeof(UnmatchedScanBackgroundService),
                typeof(StartupDbNormalizer)
            ];
            Assert.All(
                builder.Services.Where(descriptor =>
                    descriptor.ServiceType == typeof(IHostedService)),
                descriptor => Assert.Equal(ServiceLifetime.Singleton, descriptor.Lifetime));

            using var provider = builder.Services.BuildServiceProvider(
                new ServiceProviderOptions
                {
                    ValidateScopes = true,
                    ValidateOnBuild = true
                });

            foreach (var serviceType in affectedSingletonServiceTypes)
            {
                Assert.NotNull(provider.GetRequiredService(serviceType));
            }
            var handler = provider.GetRequiredService<IHttpMessageHandlerFactory>()
                .CreateHandler(nameof(PluginRepositoryClient));
            while (handler is DelegatingHandler delegating)
            {
                handler = delegating.InnerHandler!;
            }

            var transport = Assert.IsType<SocketsHttpHandler>(handler);
            Assert.False(transport.AllowAutoRedirect);
            Assert.False(transport.UseCookies);
            Assert.False(transport.UseProxy);
            Assert.Equal(ImageDownloadValidator.ConnectToValidatedAddressAsync, transport.ConnectCallback);

            using (var scope = provider.CreateScope())
            {
                foreach (var serviceType in affectedScopedServiceTypes)
                {
                    Assert.NotNull(scope.ServiceProvider.GetRequiredService(serviceType));
                }
                Assert.Single(scope.ServiceProvider.GetServices<IDownloadClientAdapter>().OfType<DelugeAdapter>());
            }

            var hostedServices = provider.GetServices<IHostedService>().ToList();
            foreach (var implementationType in affectedHostedServiceTypes)
            {
                Assert.Single(hostedServices, service =>
                    service.GetType() == implementationType);
            }

            Assert.Same(
                provider.GetRequiredService<ScanJobProcessor>(),
                provider.GetRequiredService<IScanJobProcessor>());
            Assert.Same(
                provider.GetRequiredService<MoveJobProcessor>(),
                provider.GetRequiredService<IMoveJobProcessor>());
            Assert.Same(
                provider.GetRequiredService<UnmatchedScanProcessor>(),
                provider.GetRequiredService<IUnmatchedScanProcessor>());
            Assert.Same(
                provider.GetRequiredService<LibraryFilesystemReadiness>(),
                provider.GetRequiredService<ILibraryFilesystemReadiness>());
            Assert.Same(
                provider.GetRequiredService<LibraryFilesystemReadiness>(),
                provider.GetRequiredService<ILibraryFilesystemMutationGate>());
            Assert.Same(
                provider.GetRequiredService<DownloadProcessingJobProcessor>(),
                provider.GetRequiredService<IDownloadImportProcessor>());
            Assert.Same(
                provider.GetRequiredService<MetadataRescanService>(),
                Assert.Single(hostedServices.OfType<MetadataRescanService>()));
            Assert.Same(
                provider.GetRequiredService<UnmatchedScanBackgroundService>(),
                Assert.Single(hostedServices.OfType<UnmatchedScanBackgroundService>()));
        }
        finally
        {
            Directory.Delete(contentRoot, recursive: true);
        }
    }

    [Fact]
    [Trait("Category", "Plugins")]
    public void DevelopmentComposition_RegistersFixtureServicesAndControllersOnce()
    {
        // Given an already loaded test assembly and a fake that cannot expose its types.
        var builder = CreateDevelopmentBuilder(FileService.GetTempPath());
        var incompatible = new Mock<Assembly>();
        incompatible.Setup(a => a.GetExportedTypes()).Throws<TypeLoadException>();
        var fixture = typeof(CompositionPlugin).Assembly;

        // When
        builder.AddListenarrPlugins([incompatible.Object, fixture, fixture]);
        using var provider = builder.Services.BuildServiceProvider(new ServiceProviderOptions
        {
            ValidateScopes = true,
            ValidateOnBuild = true
        });

        // Then
        incompatible.Verify(a => a.GetExportedTypes(), Times.Once);
        var service = Assert.Single(provider.GetServices<CompositionPluginService>());
        Assert.Same(provider.GetRequiredService<PluginManager>(), service.Manager);
        var parts = provider.GetRequiredService<ApplicationPartManager>();
        var controllers = new ControllerFeature();
        parts.PopulateFeature(controllers);
        Assert.Contains(typeof(PluginCompositionProbeController).GetTypeInfo(), controllers.Controllers);
    }

    public sealed class CompositionPlugin : CompositionPluginBase<CompositionPluginService>;

    public abstract class CompositionPluginBase<T> : IListenarrPlugin where T : class
    {
        public void ConfigureServices(IServiceCollection services, IConfiguration configuration)
            => services.AddSingleton<T>();
    }

    public sealed record CompositionPluginService(PluginManager Manager);

    [Fact]
    public async Task DevelopmentComposition_FfmpegServiceResolvesAndChecksThePackagedBinary()
    {
        var contentRoot = CreateContentRoot();
        try
        {
            var builder = CreateDevelopmentBuilder(contentRoot);
            using var provider = builder.Services.BuildServiceProvider(
                new ServiceProviderOptions
                {
                    ValidateScopes = true,
                    ValidateOnBuild = true
                });

            // The registration supplies the application base and the production process runner,
            // so this resolves the binary restored into the test output and runs its -version
            // check for real.
            var service = Assert.IsType<FfmpegService>(
                provider.GetRequiredService<IFfmpegService>());
            var path = await service.GetFfprobePathAsync();

            Assert.NotNull(path);
            Assert.StartsWith(
                Path.GetFullPath(AppContext.BaseDirectory),
                Path.GetFullPath(path));
        }
        finally
        {
            Directory.Delete(contentRoot, recursive: true);
        }
    }

    [Fact]
    public async Task HttpClients_KeepSafePipelineAndAttemptDiagnosticsWithoutCredentials()
    {
        // Given
        var contentRoot = CreateContentRoot();
        try
        {
            var builder = CreateDevelopmentBuilder(contentRoot);
            var logs = new List<string>();
            var logger = new Mock<ILogger>();
            logger.Setup(l => l.IsEnabled(It.IsAny<LogLevel>())).Returns(true);
            logger.Setup(l => l.Log(It.IsAny<LogLevel>(), It.IsAny<EventId>(), It.IsAny<It.IsAnyType>(),
                    It.IsAny<Exception?>(), (Func<It.IsAnyType, Exception?, string>)It.IsAny<object>()))
                .Callback(new InvocationAction(call =>
                {
                    logs.Add(call.Arguments[2]?.ToString() ?? "");
                    if (call.Arguments[3] is Exception exception) logs.Add(exception.ToString());
                }));
            var loggingProvider = new Mock<ILoggerProvider>();
            loggingProvider.Setup(p => p.CreateLogger(It.IsAny<string>())).Returns(logger.Object);
            builder.Logging.ClearProviders().AddProvider(loggingProvider.Object).SetMinimumLevel(LogLevel.Trace);
            var handler = new Mock<HttpMessageHandler>();
            handler.Protected().Setup<Task<HttpResponseMessage>>("SendAsync",
                    ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                .ReturnsAsync(() => new HttpResponseMessage(System.Net.HttpStatusCode.OK));
            // Replace only the network transport; keep production HTTP logging configuration.
            builder.Services.AddHttpClient(nameof(NotificationService)).ConfigurePrimaryHttpMessageHandler(() => handler.Object);
            builder.Services.AddHttpClient(nameof(ImageCacheService)).ConfigurePrimaryHttpMessageHandler(() => handler.Object);
            builder.Services.AddHttpClient("LoggingControl").ConfigurePrimaryHttpMessageHandler(() => handler.Object);
            using var provider = builder.Services.BuildServiceProvider(new ServiceProviderOptions
            {
                ValidateScopes = true,
                ValidateOnBuild = true
            });
            using var scope = provider.CreateScope();
            Assert.Same(scope.ServiceProvider.GetRequiredService<NotificationService>(),
                scope.ServiceProvider.GetRequiredService<INotificationService>());
            var factory = provider.GetRequiredService<IHttpClientFactory>();
            using var notifications = factory.CreateClient(nameof(NotificationService));
            using var images = factory.CreateClient(nameof(ImageCacheService));
            using var control = factory.CreateClient("LoggingControl");
            const string webhookUrl = "https://discord.com/api/webhooks/private-id/private-credential";
            using var request = new HttpRequestMessage(HttpMethod.Post, webhookUrl);
            HttpDiagnosticContext.Create(HttpDiagnosticOperation.NotificationDelivery, webhookUrl).Apply(request);

            // When
            using var response = await notifications.SendAsync(request);
            using var controlResponse = await control.GetAsync("https://private-host-marker.example/private-tracker-passkey?apikey=settings-key");
            using var imageResponse = await images.GetAsync("https://private-image-host.example/private-image-capability?signature=image-signature");

            // Then
            Assert.Equal(System.Net.HttpStatusCode.OK, response.StatusCode);
            Assert.Equal(System.Net.HttpStatusCode.OK, controlResponse.StatusCode);
            handler.Protected().Verify("SendAsync", Times.Once(), ItExpr.Is<HttpRequestMessage>(message =>
                message.RequestUri!.OriginalString == webhookUrl && message.Method == HttpMethod.Post), ItExpr.IsAny<CancellationToken>());
            Assert.Contains(logs, line => line.Contains("HTTP Pipeline completed", StringComparison.Ordinal)
                && line.Contains("Operation=Notification.Deliver", StringComparison.Ordinal)
                && line.Contains("https://discord.com/api/webhooks/<redacted>/<redacted>", StringComparison.Ordinal)
                && line.Contains("Status=200", StringComparison.Ordinal) && line.Contains("DurationMs=", StringComparison.Ordinal));
            Assert.Contains(logs, line => line.Contains("HTTP Transport completed", StringComparison.Ordinal));
            Assert.Contains(logs, line => line.Contains("Operation=Unclassified Destination=[destination omitted]", StringComparison.Ordinal));
            Assert.DoesNotContain(logs, line => line.Contains("private-host-marker", StringComparison.Ordinal));
            Assert.DoesNotContain(logs, line => line.Contains("private-tracker-passkey", StringComparison.Ordinal)
                || line.Contains("settings-key", StringComparison.Ordinal));
            Assert.DoesNotContain(logs, line => line.Contains("private-id", StringComparison.Ordinal)
                || line.Contains("private-credential", StringComparison.Ordinal));
            Assert.DoesNotContain(logs, line => line.Contains("private-image-host", StringComparison.Ordinal)
                || line.Contains("private-image-capability", StringComparison.Ordinal)
                || line.Contains("image-signature", StringComparison.Ordinal));
        }
        finally
        {
            Directory.Delete(contentRoot, recursive: true);
        }
    }


    [Fact]
    public async Task NotificationClient_IsDisposedWithOwningScope()
    {
        var contentRoot = CreateContentRoot();
        try
        {
            var builder = CreateDevelopmentBuilder(contentRoot);
            using var provider = builder.Services.BuildServiceProvider(new ServiceProviderOptions
            {
                ValidateScopes = true,
                ValidateOnBuild = true
            });
            HttpClient client;
            using (var scope = provider.CreateScope())
            {
                var service = scope.ServiceProvider.GetRequiredService<NotificationService>();
                client = scope.ServiceProvider.GetRequiredKeyedService<HttpClient>(nameof(NotificationService));
                var field = typeof(NotificationService).GetField("_httpClient",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)!;
                Assert.Same(client, field.GetValue(service));
            }
            await Assert.ThrowsAsync<ObjectDisposedException>(() => client.GetAsync("https://example.com"));
        }
        finally
        {
            Directory.Delete(contentRoot, recursive: true);
        }
    }

    [Fact]
    public async Task NotificationClient_RespectsConfiguredProxyAndPreservesOtherTransportSettings()
    {
        var contentRoot = CreateContentRoot();
        try
        {
            var builder = CreateDevelopmentBuilder(contentRoot);
            using var provider = builder.Services.BuildServiceProvider(new ServiceProviderOptions
            {
                ValidateScopes = true,
                ValidateOnBuild = true
            });
            using var scope = provider.CreateScope();
            using var defaultClient = scope.ServiceProvider.GetRequiredService<HttpClient>();
            var notificationClient = scope.ServiceProvider.GetRequiredKeyedService<HttpClient>(nameof(NotificationService));
            Assert.Equal(defaultClient.Timeout, notificationClient.Timeout);
            var factory = provider.GetRequiredService<IHttpMessageHandlerFactory>();
            static HttpClientHandler Transport(HttpMessageHandler handler)
            {
                while (handler is DelegatingHandler delegating)
                    handler = delegating.InnerHandler!;
                return Assert.IsType<HttpClientHandler>(handler);
            }
            var defaultHandler = Transport(factory.CreateHandler("default"));
            var notificationHandler = Transport(factory.CreateHandler(nameof(NotificationService)));
            Assert.False(defaultHandler.UseProxy);
            Assert.True(notificationHandler.UseProxy);
            Assert.Null(notificationHandler.Proxy);
            Assert.Equal(defaultHandler.AutomaticDecompression, notificationHandler.AutomaticDecompression);
            Assert.Equal(defaultHandler.AllowAutoRedirect, notificationHandler.AllowAutoRedirect);
            // HttpClient.DefaultProxy represents the process's configured system/environment proxy.
            // Use an isolated loopback server so no request leaves the test machine.
            using var proxy = new TcpListener(IPAddress.Loopback, 0);
            proxy.Start();
            var proxyAddress = (IPEndPoint)proxy.LocalEndpoint;
            var originalProxy = HttpClient.DefaultProxy;
            try
            {
                HttpClient.DefaultProxy = new WebProxy($"http://127.0.0.1:{proxyAddress.Port}");
                using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(15));
                const string webhook = "http://127.0.0.1:1/webhook/synthetic-proxy-token";
                using var request = new HttpRequestMessage(HttpMethod.Post, webhook);
                HttpDiagnosticContext.Create(HttpDiagnosticOperation.NotificationDelivery, webhook).Apply(request);
                var responseTask = notificationClient.SendAsync(request, cancellation.Token);
                using var connection = await proxy.AcceptTcpClientAsync(cancellation.Token);
                using var stream = connection.GetStream();
                using var reader = new StreamReader(stream, leaveOpen: true);
                var requestLine = await reader.ReadLineAsync(cancellation.Token);
                while (await reader.ReadLineAsync(cancellation.Token) is { Length: > 0 }) { }
                await stream.WriteAsync("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"u8.ToArray(), cancellation.Token);
                using var response = await responseTask;
                Assert.Equal($"POST {webhook} HTTP/1.1", requestLine);
                Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            }
            finally
            {
                HttpClient.DefaultProxy = originalProxy;
            }
        }
        finally
        {
            Directory.Delete(contentRoot, recursive: true);
        }
    }

    private static string CreateContentRoot()
    {
        var contentRoot = Path.Join(
            Path.GetTempPath(),
            "listenarr-tests",
            $"development-composition-{Guid.NewGuid():N}");
        Directory.CreateDirectory(contentRoot);
        return contentRoot;
    }

    private static WebApplicationBuilder CreateDevelopmentBuilder(string contentRoot)
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ContentRootPath = contentRoot,
            EnvironmentName = Environments.Development
        });
        var fileSystem = new LocalFileSystem();
        builder.Configuration["Listenarr:SqliteDbPath"] = Path.Join(
            contentRoot,
            "composition.db");
        builder.AddListenarrApiServices(fileSystem);
        builder.Services.AddListenarrInfrastructureComposition(
            builder.Configuration,
            builder.Environment);
        return builder;
    }
}

// An empty MVC discovery fixture with no actions or endpoints.
public sealed class PluginCompositionProbeController
{
}
