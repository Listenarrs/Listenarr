using System.Net;
using System.Reflection;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Http;

namespace Listenarr.Tests.Features.Api.Features.Indexers;

[Trait("Name", "IndexerDebugSearchWorkflowTests")]
[Trait("Category", "Security")]
public sealed class IndexerDebugSearchWorkflowTests : BaseTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ParsedSearchFailure_OmitsRemoteExceptionAndParserPath(bool transportFailure)
    {
        const string marker = "synthetic-debug-property-capability";
        var logs = new CredentialLogRecorder<IndexerDebugSearchWorkflow>();
        using var response = new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("[{\"" + marker + "\":[ invalid ]}]")
        };
        using var http = new HttpClient(new DelegatingHandlerMock((_, _) =>
        {
            if (transportFailure)
                throw new HttpRequestException(marker, new Exception(marker), HttpStatusCode.ServiceUnavailable);
            return Task.FromResult(response);
        }));
        var workflow = new IndexerDebugSearchWorkflow(http, logs);
        var context = new DefaultHttpContext();
        context.Request.Scheme = "http";
        context.Request.Host = new HostString("example.com");
        var method = typeof(IndexerDebugSearchWorkflow).GetMethod("TryGetParsedResultsAsync",
            BindingFlags.Instance | BindingFlags.NonPublic)!;
        var results = await (Task<List<SearchResult>>)method.Invoke(workflow,
            [new Indexer { Id = 7 }, 7, "fixture", context.Request, context])!;
        Assert.Empty(results);
        logs.AssertNoCredentials(marker);
        Assert.Contains(logs.Lines, line => line.Contains(transportFailure ? "HttpStatus = 503" : "JsonException", StringComparison.Ordinal));
    }
}
