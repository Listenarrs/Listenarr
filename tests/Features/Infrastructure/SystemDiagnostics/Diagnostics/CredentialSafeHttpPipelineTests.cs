using System.Collections.Concurrent;
using System.Net;
using Listenarr.Infrastructure.DependencyInjection.Platform;
using Listenarr.Tests.Common;
using Microsoft.Extensions.Configuration;
using Polly;

namespace Listenarr.Tests.Features.Infrastructure.SystemDiagnostics.Diagnostics;

[Trait("Name", "CredentialSafeHttpPipelineTests")]
[Trait("Category", "Security")]
public sealed class CredentialSafeHttpPipelineTests : BaseTests
{
    private sealed class Transport(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            send(request, cancellationToken);
    }

    private sealed class Recorder : ILogger<CredentialSafeHttpClientLogger>
    {
        internal ConcurrentQueue<string> Lines { get; } = new();
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<TState>(LogLevel level, EventId id, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            Lines.Enqueue(formatter(state, exception));
            if (exception != null) Lines.Enqueue(exception.ToString());
            if (state is IEnumerable<KeyValuePair<string, object?>> fields)
                foreach (var field in fields)
                    Lines.Enqueue(field.Value?.ToString() ?? "");
        }

        internal void AssertProtected(params string[] markers)
        {
            Assert.NotEmpty(Lines);
            var text = string.Join("\n", Lines);
            foreach (var marker in markers)
            {
                Assert.DoesNotContain(marker, text, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain(Uri.EscapeDataString(marker), text, StringComparison.OrdinalIgnoreCase);
            }
        }
    }

    private static ServiceProvider CreateProvider(Recorder recorder, Transport transport, bool retry = false)
    {
        var services = new ServiceCollection();
        services.AddLogging(builder => builder.SetMinimumLevel(LogLevel.Trace));
        services.AddSingleton<ILogger<CredentialSafeHttpClientLogger>>(recorder);
        services.AddPlatformHttpClients(new ConfigurationBuilder().Build());
        var client = services.AddHttpClient("DiagnosticTest").ConfigurePrimaryHttpMessageHandler(() => transport);
        if (retry)
            client.AddPolicyHandler(Policy.HandleResult<HttpResponseMessage>(response => response.StatusCode == HttpStatusCode.ServiceUnavailable).RetryAsync(1));
        return services.BuildServiceProvider();
    }

    [Fact]
    public async Task Retry_RecordsOnePipelineAndTwoTransportAttemptsWithoutChangingPayload()
    {
        const string marker = "synthetic-retry-key+/=";
        var recorder = new Recorder();
        var attempts = 0;
        var url = "https://indexer.example/api?apikey=" + Uri.EscapeDataString(marker);
        using var provider = CreateProvider(recorder, new Transport(async (request, ct) =>
        {
            Assert.Equal(url, request.RequestUri!.OriginalString);
            Assert.Equal(marker, await request.Content!.ReadAsStringAsync(ct));
            Assert.Equal(marker, request.Headers.GetValues("X-Api-Key").Single());
            return new HttpResponseMessage(Interlocked.Increment(ref attempts) == 1
                ? HttpStatusCode.ServiceUnavailable : HttpStatusCode.OK);
        }), retry: true);
        using var http = provider.GetRequiredService<IHttpClientFactory>().CreateClient("DiagnosticTest");
        using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = new StringContent(marker) };
        request.Headers.Add("X-Api-Key", marker);
        HttpDiagnosticContext.Create(HttpDiagnosticOperation.IndexerSearch, url, [marker]).Apply(request);
        using var response = await http.SendAsync(request);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(2, attempts);
        Assert.Single(recorder.Lines, line => line.StartsWith("HTTP Pipeline started:", StringComparison.Ordinal));
        Assert.Single(recorder.Lines, line => line.StartsWith("HTTP Pipeline completed:", StringComparison.Ordinal) && line.Contains("Status=200"));
        Assert.Equal(2, recorder.Lines.Count(line => line.StartsWith("HTTP Transport completed:", StringComparison.Ordinal)));
        Assert.Contains(recorder.Lines, line => line.StartsWith("HTTP Transport completed:", StringComparison.Ordinal) && line.Contains("Status=503"));
        recorder.AssertProtected(marker);
    }

    [Fact]
    public async Task Cancellation_PropagatesAndLogsOnlySafeFailureMetadata()
    {
        const string marker = "synthetic-cancellation-capability";
        var recorder = new Recorder();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var provider = CreateProvider(recorder, new Transport(async (_, ct) =>
        {
            entered.TrySetResult();
            try { await Task.Delay(Timeout.Infinite, ct); }
            catch (OperationCanceledException) { throw new OperationCanceledException(marker, ct); }
            throw new InvalidOperationException("Unreachable");
        }));
        using var http = provider.GetRequiredService<IHttpClientFactory>().CreateClient("DiagnosticTest");
        using var request = new HttpRequestMessage(HttpMethod.Get, "https://" + marker + ".example/download");
        HttpDiagnosticContext.Create(HttpDiagnosticOperation.DirectDownload, null).Apply(request);
        using var cts = new CancellationTokenSource();
        var pending = http.SendAsync(request, cts.Token);
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        await cts.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
        Assert.Contains(recorder.Lines, line => line.StartsWith("HTTP Pipeline failed:", StringComparison.Ordinal) && line.Contains("Cancelled=True"));
        Assert.Contains(recorder.Lines, line => line.StartsWith("HTTP Transport failed:", StringComparison.Ordinal) && line.Contains("Cancelled=True"));
        recorder.AssertProtected(marker);
    }

    [Fact]
    public async Task ConcurrentCredentialRotation_UsesRequestLocalContextAndDoesNotCrossContaminate()
    {
        const string oldMarker = "synthetic-old-rotation-key";
        const string newMarker = "synthetic-new-rotation-key";
        var recorder = new Recorder();
        var bothEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var entered = 0;
        using var provider = CreateProvider(recorder, new Transport(async (request, ct) =>
        {
            var supplied = request.Headers.GetValues("X-Api-Key").Single();
            Assert.Contains(supplied, new[] { oldMarker, newMarker });
            Assert.Contains(supplied, request.RequestUri!.Host);
            if (Interlocked.Increment(ref entered) == 2) bothEntered.TrySetResult();
            await bothEntered.Task.WaitAsync(TimeSpan.FromSeconds(10), ct);
            return new HttpResponseMessage(supplied == oldMarker ? HttpStatusCode.OK : HttpStatusCode.Forbidden);
        }));
        using var http = provider.GetRequiredService<IHttpClientFactory>().CreateClient("DiagnosticTest");
        async Task<HttpStatusCode> Send(string marker, HttpDiagnosticOperation operation)
        {
            var url = "https://" + marker + ".example/api?apikey=" + marker;
            using var request = new HttpRequestMessage(HttpMethod.Get, url);
            request.Headers.Add("X-Api-Key", marker);
            HttpDiagnosticContext.Create(operation, url, [marker]).Apply(request);
            using var response = await http.SendAsync(request);
            return response.StatusCode;
        }
        var results = await Task.WhenAll(Send(oldMarker, HttpDiagnosticOperation.IndexerSearch),
            Send(newMarker, HttpDiagnosticOperation.SabnzbdQueue));
        Assert.Equal(new[] { HttpStatusCode.OK, HttpStatusCode.Forbidden }, results);
        Assert.Contains(recorder.Lines, line => line.StartsWith("HTTP Pipeline completed:", StringComparison.Ordinal) &&
            line.Contains("Operation=Indexer.Search Destination=[redacted-url] Status=200"));
        Assert.Contains(recorder.Lines, line => line.StartsWith("HTTP Pipeline completed:", StringComparison.Ordinal) &&
            line.Contains("Operation=SABnzbd.Queue Destination=[redacted-url] Status=403"));
        recorder.AssertProtected(oldMarker, newMarker);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task DiagnosticSend_DisposesRequestButNotCallerContent(bool fail)
    {
        HttpRequestMessage? sent = null;
        using var content = new StringContent("fixture-payload");
        using var http = new HttpClient(new Transport(async (request, ct) =>
        {
            sent = request;
            Assert.Equal("fixture-payload", await request.Content!.ReadAsStringAsync(ct));
            if (fail) throw new HttpRequestException("fixture failure");
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("fixture-response") };
        }));
        const string url = "https://example.com/probe";
        var context = HttpDiagnosticContext.Create(HttpDiagnosticOperation.IndexerSearch, url);
        if (fail)
            await Assert.ThrowsAsync<HttpRequestException>(() => context.SendAsync(http, HttpMethod.Post, url, CancellationToken.None, content));
        else
        {
            using var response = await context.SendAsync(http, HttpMethod.Post, url, CancellationToken.None, content);
            Assert.Equal("fixture-response", await response.Content.ReadAsStringAsync());
        }

        Assert.NotNull(sent);
        Assert.Throws<ObjectDisposedException>(() => sent.Content = null);
        Assert.Equal("fixture-payload", await content.ReadAsStringAsync());
    }
}
