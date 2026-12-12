using System.Diagnostics.CodeAnalysis;
using Listenarr.Tests.Builders;
using Microsoft.EntityFrameworkCore;

namespace Listenarr.Tests.Common
{
    public class BaseTests : IAsyncLifetime
    {
        protected TempFileService FileService { get; set; }

        protected ServiceCollection _services;
        protected ServiceProvider _provider;

        protected IApplicationSettingsRepository _applicationSettingsRepository;
        protected IDownloadRepository _downloadRepository;
        protected IDownloadClientConfigurationRepository _downloadClientConfigurationRepository;
        protected IRemotePathMappingRepository _remotePathMappingRepository;
        protected IHistoryRepository _historyRepository;
        protected IAudiobookRepository _audiobookRepository;
        protected IAudiobookFileRepository _audiobookFileRepository;
        protected IDownloadProcessingJobRepository _downloadProcessingJobRepository;
        protected IIndexerRepository _indexerRepository;
        protected IDownloadHistoryRepository _downloadHistoryRepository;
        protected IQualityProfileRepository _qualityProfileRepository;
        protected IMoveJobRepository _moveJobRepository;
        protected IRootFolderRepository _rootFolderRepository;
        protected IApplicationPathService _applicationPathService;

        public BaseTests()
        {
            FileService = new TempFileService();
            Init();
        }

        [MemberNotNull(
            nameof(_services),
            nameof(_provider),
            nameof(_applicationSettingsRepository),
            nameof(_downloadClientConfigurationRepository),
            nameof(_downloadRepository),
            nameof(_remotePathMappingRepository),
            nameof(_historyRepository),
            nameof(_audiobookRepository),
            nameof(_audiobookFileRepository),
            nameof(_downloadProcessingJobRepository),
            nameof(_indexerRepository),
            nameof(_downloadHistoryRepository),
            nameof(_qualityProfileRepository),
            nameof(_moveJobRepository),
            nameof(_rootFolderRepository),
            nameof(_applicationPathService)
        )]
        public void Init(Action<ServiceCollectionBuilder>? configureBuilder = null)
        {
            var builder = new ServiceCollectionBuilder()
                .WithContentRootPath(FileService.GetTempPath());

            configureBuilder?.Invoke(builder);
            _services = builder.Build(_services);

            _provider?.Dispose();
            _provider = _services.BuildServiceProvider();

            _applicationSettingsRepository = _provider.GetRequiredService<IApplicationSettingsRepository>();
            _downloadClientConfigurationRepository = _provider.GetRequiredService<IDownloadClientConfigurationRepository>();
            _downloadRepository = _provider.GetRequiredService<IDownloadRepository>();
            _remotePathMappingRepository = _provider.GetRequiredService<IRemotePathMappingRepository>();
            _historyRepository = _provider.GetRequiredService<IHistoryRepository>();
            _audiobookRepository = _provider.GetRequiredService<IAudiobookRepository>();
            _audiobookFileRepository = _provider.GetRequiredService<IAudiobookFileRepository>();
            _downloadProcessingJobRepository = _provider.GetRequiredService<IDownloadProcessingJobRepository>();
            _indexerRepository = _provider.GetRequiredService<IIndexerRepository>();
            _downloadHistoryRepository = _provider.GetRequiredService<IDownloadHistoryRepository>();
            _qualityProfileRepository = _provider.GetRequiredService<IQualityProfileRepository>();
            _moveJobRepository = _provider.GetRequiredService<IMoveJobRepository>();
            _rootFolderRepository = _provider.GetRequiredService<IRootFolderRepository>();
            _applicationPathService = _provider.GetRequiredService<IApplicationPathService>();
        }

        public virtual async Task InitializeAsync()
        {
            await FileService.InitializeAsync();
        }

        /// <summary>
        /// Rebuilds the services on a SQLite file database, for code under test that relies on set-based
        /// updates (ExecuteUpdate), which the in-memory provider cannot run.
        /// </summary>
        protected async Task InitWithSqliteDatabaseAsync(Action<ServiceCollectionBuilder>? configureBuilder = null, bool migrate = false)
        {
            var databasePath = Path.Join(FileService.GetTempDirectory("sqlite-database"), "listenarr.db");
            _services = null!;
            Init(builder =>
            {
                builder.WithSqliteDatabase(databasePath);
                configureBuilder?.Invoke(builder);
            });

            var factory = _provider.GetRequiredService<IDbContextFactory<ListenArrDbContext>>();
            await using var db = await factory.CreateDbContextAsync();
            if (migrate)
                await db.Database.MigrateAsync();
            else
                await db.Database.EnsureCreatedAsync();
        }

        public virtual async Task DisposeAsync()
        {
            await FileService.DisposeAsync();
            await _provider.DisposeAsync();
        }

        public async Task<ApplicationSettings> CreateApplicationSettings()
        {
            return await _applicationSettingsRepository.SaveAsync(new ApplicationSettingsBuilder()
                .Build());
        }

        public async Task<DownloadClientConfiguration> CreateDownloadClientConfiguration()
        {
            return await _downloadClientConfigurationRepository.SaveAsync(new DownloadClientConfigurationBuilder()
                .Build());
        }

        public async Task<Audiobook> CreateAudiobook()
        {
            return await _audiobookRepository.AddAsync(new AudiobookBuilder()
                .WithBasePath(FileService.GetTempPath())
                .Build());
        }

        protected async Task<RootFolder> AddAuthorizedRootAsync(
            string path,
            string name = "Test Library Root",
            FileSystemCaseSensitivityMode? caseSensitivityMode = null)
        {
            Directory.CreateDirectory(path);
            var resolvedMode = caseSensitivityMode
                ?? (FileSystemPathSemantics.CurrentHostDefault.CaseSensitivity
                    == FileSystemCaseSensitivity.Sensitive
                        ? FileSystemCaseSensitivityMode.Sensitive
                        : FileSystemCaseSensitivityMode.Insensitive);
            var semanticsResolution = await _provider
                .GetRequiredService<IFileSystemSemanticsResolver>()
                .ResolveAsync(path, resolvedMode);
            Assert.Equal(PathIdentityState.Valid, semanticsResolution.State);
            var identity = await _provider
                .GetRequiredService<IDirectoryObjectIdentityResolver>()
                .ResolveAsync(path);
            Assert.True(
                identity.IsAvailable,
                identity.UnavailableReason
                    ?? "The test library root has no physical directory identity.");

            var semantics = semanticsResolution.Semantics;
            var canonicalPath = FileSystemPathIdentity.Canonicalize(
                path,
                semantics.Syntax);
            var root = (await _rootFolderRepository.GetAllAsync())
                .SingleOrDefault(candidate => FileSystemPathIdentity.AreEquivalent(
                    candidate.Path,
                    canonicalPath,
                    semantics));
            var isNew = root == null;
            root ??= new RootFolderBuilder()
                .WithName(name)
                .WithPath(canonicalPath)
                .WithCaseSensitivityMode(resolvedMode)
                .Build();
            root.CaseSensitivityMode = resolvedMode;
            root.ResolvedCaseSensitivity = semantics.CaseSensitivity;
            root.PathIdentityState = PathIdentityState.Valid;
            root.PathIdentityKey = FileSystemPathIdentity.CreateKey(
                "root",
                canonicalPath,
                semantics);
            root.DirectoryObjectIdentityVersion = identity.Version;
            root.DirectoryObjectIdentity = identity.Value;
            root.DirectoryObjectIdentityUnavailableReason = identity.UnavailableReason;
            if (isNew)
            {
                await _rootFolderRepository.AddAsync(root);
            }
            else
            {
                await _rootFolderRepository.UpdateAsync(root);
            }

            return root;
        }
    }
}
