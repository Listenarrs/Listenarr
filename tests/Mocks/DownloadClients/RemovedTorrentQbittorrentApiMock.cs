using System.Net;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Mocks.DownloadClients
{
    /// <summary>
    /// A qBittorrent that accepts a login and does not know the torrent: every other request is
    /// answered with the base mock's 404.
    /// </summary>
    public sealed class RemovedTorrentQbittorrentApiMock : BaseApiMock
    {
        public RemovedTorrentQbittorrentApiMock()
        {
            AddRoute("api/v2/auth/login", (_, _) => Task.FromResult(
                new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("Ok.") }), HttpMethod.Post);
        }
    }
}
