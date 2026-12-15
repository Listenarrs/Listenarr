using Listenarr.Tests.Common;

namespace Listenarr.Tests.Mocks.DownloadClients;

internal sealed class CredentialResponseApiMock : BaseApiMock
{
    public CredentialResponseApiMock(Func<HttpRequestMessage, Task<HttpResponseMessage>> respond)
    {
        AddRoute(".*", (request, _) => respond(request));
    }
}
