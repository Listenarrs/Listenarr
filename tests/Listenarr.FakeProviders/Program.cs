using Listenarr.Api.Startup;
using Listenarr.FakeProviders.Routes;
using Listenarr.Infrastructure.DependencyInjection;
using Listenarr.Infrastructure.DependencyInjection.Workers;
using Listenarr.Infrastructure.FileSystem;
using Listenarr.Infrastructure.Realtime.DependencyInjection;
using Listenarr.Infrastructure.Persistence;
using Listenarr.Infrastructure.Library.Moving;
using Listenarr.Application.Downloads.Contracts;

namespace Listenarr.FakeProviders;

public static class FakeProvidersHost
{
    /// <summary>
    /// Registers the unmatched scan worker for test hosts that run with background services disabled.
    /// The worker registration is internal to Infrastructure; this assembly is a friend, while the
    /// backend-integration test assembly is not, so it reaches the worker through here.
    /// </summary>
    public static void AddUnmatchedScanWorker(IServiceCollection services) =>
        services.AddUnmatchedScanWorker();

    public static async Task Main(string[] args)
    {
        var realtimeLogSink = RealtimeLoggingExtensions.CreateListenarrRealtimeLogSink();
        var bootstrapFileSystem = new LocalFileSystem();
        var builder = ListenarrBuilderFactory.Create(args, realtimeLogSink, bootstrapFileSystem);

        builder.AddListenarrApiServices(bootstrapFileSystem);
        builder.Services.AddListenarrInfrastructureComposition(builder.Configuration, builder.Environment);
        // The background workers are off in this host (LISTENARR_DISABLE_HOSTED_SERVICES); the import
        // tests driving this host still need the unmatched scan to run.
        builder.Services.AddUnmatchedScanWorker();
        // Only the isolated E2E fixture writes this marker after restoring its
        // seed. Other browser tests keep their existing disabled-worker behavior.
        if (File.Exists(Path.Join(builder.Environment.ContentRootPath, "config", "e2e-placement-workers")))
        {
            builder.Services.AddLibraryMoveAndScanWorkers();
            builder.Services.AddSingleton<IMoveFaultInjector>(new PlacementMoveCrashInjector(
                Path.Join(builder.Environment.ContentRootPath, "config")));
            builder.Services.ConfigureDbContext<ListenArrDbContext>(options =>
                options.AddInterceptors(new PlacementCrashInterceptor(
                    Path.Join(builder.Environment.ContentRootPath, "config"))));
        }
        var enableDownloadScenarios = builder.Configuration[DownloadScenarioEndpoints.EnableVariable] == "1";
        var enableImportMatrix = builder.Configuration[DownloadScenarioEndpoints.MatrixEnableVariable] == "1";
        if (enableImportMatrix)
        {
            builder.Services.ConfigureDbContext<ListenArrDbContext>(options =>
                options.AddInterceptors(new DownloadImportCrashInterceptor(
                    Path.Join(builder.Environment.ContentRootPath, "config"))));
        }
        var enablePublicDirect = builder.Configuration[DirectDownloadScenarioEndpoints.EnableVariable] == "1";
        builder.Services.AddListenarrExternalApiTestStub(enableDownloadScenarios, enableImportMatrix, enablePublicDirect);

        var app = builder.Build();

        app.Services.ApplyListenarrDatabaseMigrations();
        await app.RunListenarrStartupTasksAsync();

        // The normal worker performs this recovery on startup. Matrix tests drive
        // its cycles explicitly, so invoke the same recovery service once here.
        if (enableImportMatrix)
        {
            using var scope = app.Services.CreateScope();
            await scope.ServiceProvider.GetRequiredService<IDownloadProcessingJobService>().ResetStuckJobsAsync();
        }

        realtimeLogSink.InitializeListenarrRealtimeLogging(app.Services);

        app.UseListenarrRequestPipeline(endpoints => endpoints.MapListenarrRealtimeHubs(app.Environment));
        if (enableDownloadScenarios)
        {
            DownloadScenarioEndpoints.Map(app);
        }
        if (enableImportMatrix)
        {
            DownloadScenarioEndpoints.MapMatrix(app);
        }
        if (enablePublicDirect)
        {
            DirectDownloadScenarioEndpoints.Map(app);
        }

        app.Run();
    }
}
