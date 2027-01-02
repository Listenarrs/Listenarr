using System.Net;

namespace Listenarr.Tests.Common
{
    /// <summary>
    /// Answers real HTTP requests on a loopback port from an API mock, for production code that
    /// builds its own HttpClient and so cannot be given the mock as its handler.
    /// </summary>
    public sealed class LoopbackApiServer : IDisposable
    {
        private readonly HttpListener _listener;
        private readonly HttpMessageInvoker _api;

        private LoopbackApiServer(HttpListener listener, int port, BaseApiMock api)
        {
            _listener = listener;
            _api = new HttpMessageInvoker(api, disposeHandler: false);
            Port = port;
        }

        public int Port { get; }

        public static LoopbackApiServer Start(BaseApiMock api)
        {
            for (var attempt = 0; attempt < 20; attempt++)
            {
                var port = Random.Shared.Next(20000, 60000);
                var listener = new HttpListener();
                listener.Prefixes.Add($"http://127.0.0.1:{port}/");
                try
                {
                    listener.Start();
                }
                catch (HttpListenerException)
                {
                    listener.Close();
                    continue;
                }

                var server = new LoopbackApiServer(listener, port, api);
                _ = server.ServeAsync();
                return server;
            }

            throw new InvalidOperationException("No free loopback port for the API mock");
        }

        private async Task ServeAsync()
        {
            while (_listener.IsListening)
            {
                HttpListenerContext context;
                try
                {
                    context = await _listener.GetContextAsync();
                }
                catch (Exception ex) when (ex is HttpListenerException or ObjectDisposedException)
                {
                    return;
                }

                using var request = ToRequestMessage(context.Request);
                using var response = await _api.SendAsync(request, CancellationToken.None);
                context.Response.StatusCode = (int)response.StatusCode;
                await response.Content.CopyToAsync(context.Response.OutputStream);
                context.Response.Close();
            }
        }

        private static HttpRequestMessage ToRequestMessage(HttpListenerRequest received)
        {
            var request = new HttpRequestMessage(new HttpMethod(received.HttpMethod), received.Url);
            if (received.HasEntityBody)
            {
                request.Content = new StreamContent(received.InputStream);
            }

            foreach (var name in received.Headers.AllKeys.OfType<string>())
            {
                var values = received.Headers.GetValues(name) ?? [];
                if (!request.Headers.TryAddWithoutValidation(name, values))
                {
                    request.Content?.Headers.TryAddWithoutValidation(name, values);
                }
            }

            return request;
        }

        public void Dispose()
        {
            _listener.Close();
            _api.Dispose();
        }
    }
}
