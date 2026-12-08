using Listenarr.Infrastructure.Torrents;
using Listenarr.Tests.Builders;
using Microsoft.Extensions.Logging.Abstractions;

namespace Listenarr.Tests.Common;

internal sealed class DownloadClientContractHarness : IDisposable
{
    private readonly List<HttpClient> _clients = [];
    public DownloadClientContractProtocolFixture Protocol { get; }
    public IDownloadClientAdapter Adapter { get; }
    public DownloadClientConfiguration Client { get; }
    public PreparedDownloadSubmission Submission { get; }
    public string ExternalId { get; }

    public DownloadClientContractHarness(string clientType)
    {
        Protocol = new(clientType);
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(() =>
        {
            var client = new HttpClient(Protocol, disposeHandler: false);
            _clients.Add(client);
            return client;
        });
        Client = new DownloadClientConfigurationBuilder().WithType(clientType).WithHost("client.invalid")
            .WithPassword("fixture").WithApiKey("fixture").Build();
        Adapter = clientType switch
        {
            "qbittorrent" => new QbittorrentAdapter(factory.Object, Mock.Of<ITorrentFileDownloader>(), NullLogger<QbittorrentAdapter>.Instance),
            "transmission" => new TransmissionAdapter(factory.Object, Mock.Of<ITorrentFileDownloader>(), NullLogger<TransmissionAdapter>.Instance),
            "sabnzbd" => new SabnzbdAdapter(factory.Object, Mock.Of<INzbUrlResolver>(), NullLogger<SabnzbdAdapter>.Instance),
            "nzbget" => new NzbgetAdapter(factory.Object, Mock.Of<INzbUrlResolver>(), NullLogger<NzbgetAdapter>.Instance),
            _ => throw new ArgumentOutOfRangeException(nameof(clientType))
        };
        var torrent = Adapter.Protocol == DownloadProtocol.Torrent;
        ExternalId = torrent ? DownloadClientContractProtocolFixture.TorrentId : DownloadClientContractProtocolFixture.UsenetId;
        Submission = torrent
            ? new PreparedTorrentSubmission("Book", "Author", "Book", "test", null, "en", 3, "fixture", ExternalId, [1, 2, 3], null, "Book.torrent", [])
            : new PreparedUsenetSubmission("Book", "Author", "Book", "test", null, "en", 3, "fixture", [1, 2, 3], "Book.nzb");
    }
    public void Dispose()
    {
        foreach (var client in _clients) client.Dispose();
        Protocol.Dispose();
    }
}
