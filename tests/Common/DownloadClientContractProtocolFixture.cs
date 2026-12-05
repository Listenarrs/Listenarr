using System.Net;
using System.Text;
using System.Text.Json;
using System.Web;
using System.Xml.Linq;

namespace Listenarr.Tests.Common;

/// <summary>Protocol responses only: contract tests always exercise the real adapter and workflows.</summary>
internal sealed class DownloadClientContractProtocolFixture(string clientType) : HttpMessageHandler
{
    internal const string TorrentId = "abcdef1234567890abcdef1234567890abcdef12";
    internal const string UsenetId = "101";
    public bool HoldSubmission { get; set; }
    public TaskCompletionSource SubmissionStarted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public bool FailPolling { get; set; }
    public bool IncompletePolling { get; set; }
    public string Category { get; set; } = "listenarr";

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var path = request.RequestUri!.AbsolutePath;
        var query = HttpUtility.ParseQueryString(request.RequestUri.Query);
        var body = request.Content == null ? "" : await request.Content.ReadAsStringAsync(cancellationToken);
        if (clientType == "qbittorrent")
        {
            if (path.EndsWith("/app/preferences", StringComparison.Ordinal)) return Json(new { max_ratio_enabled = false, max_ratio = -1, max_seeding_time_enabled = false, max_seeding_time = -1 });
            if (path.EndsWith("/auth/login", StringComparison.Ordinal)) return Text("Ok.");
            if (path.EndsWith("/torrents/add", StringComparison.Ordinal)) return Text("Ok.");
            if (path.EndsWith("/torrents/info", StringComparison.Ordinal))
            {
                if (FailPolling) return new(HttpStatusCode.ServiceUnavailable);
                if (IncompletePolling) return Json(new object[] { new { name = "missing hash" } });
                if (query["category"] is { } category && category != Category) return Json(Array.Empty<object>());
                return Json(new[] { new { hash = TorrentId, name = "Book.m4b", category = Category, state = "uploading", progress = 1, size = 100, downloaded = 100, amount_left = 0, save_path = "/downloads", content_path = "/downloads/Book.m4b" } });
            }
            if (path.EndsWith("/torrents/files", StringComparison.Ordinal)) return Json(new[] { new { name = "Book.m4b", size = 100, progress = 1 } });
        }
        if (clientType == "transmission")
        {
            using var document = JsonDocument.Parse(body);
            var method = document.RootElement.GetProperty("method").GetString();
            if (method == "session-get") return Json(new { result = "success", arguments = new Dictionary<string, object> { ["seedRatioLimited"] = false, ["seedRatioLimit"] = 0, ["idle-seeding-limit-enabled"] = false, ["idle-seeding-limit"] = 0 } });
            if (method == "torrent-add") return Json(new { result = "success", arguments = new Dictionary<string, object> { ["torrent-added"] = new { id = 1, hashString = TorrentId } } });
            if (method == "torrent-get")
            {
                if (FailPolling) return new(HttpStatusCode.ServiceUnavailable);
                object[] items = IncompletePolling ? [new { name = "missing identity" }] :
                    [new { id = 1, hashString = TorrentId, name = "Book.m4b", labels = new[] { Category }, status = 6, percentDone = 1, totalSize = 100, leftUntilDone = 0, downloadDir = "/downloads", files = new[] { new { name = "Book.m4b", length = 100, bytesCompleted = 100 } }, fileStats = new[] { new { wanted = true, bytesCompleted = 100 } } }];
                return Json(new { result = "success", arguments = new { torrents = items } });
            }
        }
        if (clientType == "sabnzbd")
        {
            var mode = query["mode"];
            if (request.Method == HttpMethod.Post) return Json(new { status = true, nzo_ids = new[] { UsenetId } });
            if (FailPolling) return new(HttpStatusCode.ServiceUnavailable);
            if (mode == "queue")
                return IncompletePolling ? Json(new { queue = new { } }) : Json(new { queue = new { slots = new[] { new { nzo_id = UsenetId, filename = "Book", cat = Category, status = "Downloading", mb = "100", mbleft = "50", percentage = "50" } } } });
            if (mode == "history") return Json(new { history = new { slots = Array.Empty<object>(), noofslots = 0 } });
        }
        if (clientType == "nzbget")
        {
            var method = XDocument.Parse(body).Root!.Element("methodName")!.Value;
            if (method == "append")
            {
                SubmissionStarted.TrySetResult();
                if (HoldSubmission) await Task.Delay(Timeout.Infinite, cancellationToken);
                return Xml(new XElement("int", UsenetId));
            }
            if (FailPolling) return new(HttpStatusCode.ServiceUnavailable);
            if (method == "listgroups")
            {
                if (IncompletePolling) return Xml(new XElement("string", "not a group array"));
                return Xml(new XElement("array", new XElement("data", new XElement("value", new XElement("struct",
                    Member("NZBID", 101), Member("NZBName", "Book"), Member("Category", Category), Member("Status", "DOWNLOADING"),
                    Member("FileSizeMB", 100), Member("RemainingSizeMB", 50), Member("DownloadRate", 1))))));
            }
            if (method == "history") return Xml(new XElement("array", new XElement("data")));
        }
        throw new InvalidOperationException($"Unexpected {clientType} fixture request: {request.Method} {path} {body}");
    }

    private static HttpResponseMessage Text(string value) => new(HttpStatusCode.OK) { Content = new StringContent(value) };
    private static HttpResponseMessage Json(object value) => new(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(value), Encoding.UTF8, "application/json") };
    private static XElement Member(string name, object value) => new("member", new XElement("name", name), new XElement("value", new XElement(value is int ? "int" : "string", value)));
    private static HttpResponseMessage Xml(XElement value) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(new XElement("methodResponse", new XElement("params", new XElement("param", new XElement("value", value)))).ToString(), Encoding.UTF8, "text/xml")
    };
}
