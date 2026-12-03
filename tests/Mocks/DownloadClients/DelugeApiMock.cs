using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Mocks.DownloadClients;

public class DelugeApiMock : BaseApiMock
{
    public bool Authenticated { get; set; }
    public bool DaemonConnected { get; set; } = true;
    public bool LabelPluginEnabled { get; set; } = true;
    public bool FailLabelAssignment { get; set; }
    public bool FailLabelCreation { get; set; }
    public bool CreateLabelThenFail { get; set; }
    public bool FailRemoval { get; set; }
    public bool ReturnNullAddId { get; set; }
    public string? UpdateUiResponseOverride { get; set; }
    public bool FailRequests { get; set; }
    public Action? OnLabelAssignment { get; set; }
    public CancellationToken? RemovalToken { get; private set; }
    public string CookiePath { get; set; } = "/";
    public HashSet<string> Labels { get; } = new(StringComparer.Ordinal);
    public Dictionary<string, string> TorrentLabels { get; } = new(StringComparer.OrdinalIgnoreCase);
    public ConcurrentQueue<(string Method, JsonElement Parameters)> RpcCalls { get; } = new();
    public ConcurrentDictionary<string, bool> Sessions { get; } = new();

    public DelugeApiMock()
    {
        AddRoute("json", HandleRpc, HttpMethod.Post);
    }

    private async Task<HttpResponseMessage> HandleRpc(HttpRequestMessage request, CancellationToken ct)
    {
        if (FailRequests) return new HttpResponseMessage(HttpStatusCode.InternalServerError);
        using var document = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
        var method = document.RootElement.GetProperty("method").GetString()!;
        var parameters = document.RootElement.GetProperty("params");
        RpcCalls.Enqueue((method, parameters.Clone()));
        if (method != "auth.login" && (!request.Headers.TryGetValues("Cookie", out var cookies)
            || !cookies.Any(cookie => Sessions.Keys.Any(session => cookie.Contains("_session_id=" + session, StringComparison.Ordinal)))))
        {
            return MockUtils.GetCannedResponse("""{"id":1,"result":null,"error":{"code":1,"message":"Not authenticated"}}""");
        }
        object? result = null;
        object? error = null;
        switch (method)
        {
            case "auth.login":
                Authenticated = parameters[0].GetString() == "deluge";
                result = Authenticated;
                break;
            case "web.connected": result = DaemonConnected; break;
            case "web.get_hosts": result = new object[] { new object[] { "host_id_1", "localhost", 58846, "localclient" } }; break;
            case "web.connect": DaemonConnected = true; result = true; break;
            case "core.get_enabled_plugins": result = LabelPluginEnabled ? new[] { "Label" } : Array.Empty<string>(); break;
            case "label.get_labels":
                if (!LabelPluginEnabled) error = new { message = "Unknown method", code = 2 };
                else result = Labels.ToArray();
                break;
            case "label.add":
                var label = parameters[0].GetString()!;
                if (CreateLabelThenFail) Labels.Add(label);
                if (FailLabelCreation || CreateLabelThenFail || !Labels.Add(label)) error = new { message = "Unable to add label", code = 4 };
                break;
            case "label.set_torrent":
                OnLabelAssignment?.Invoke();
                ct.ThrowIfCancellationRequested();
                var targetLabel = parameters[1].GetString()!;
                if (!LabelPluginEnabled || FailLabelAssignment || !Labels.Contains(targetLabel)) error = new { message = "Unknown label", code = 4 };
                else TorrentLabels[parameters[0].GetString()!] = targetLabel;
                break;
            case "core.add_torrent_file":
            case "core.add_torrent_magnet": result = ReturnNullAddId ? null : "ABCDEF1234567890"; break;
            case "core.remove_torrent": RemovalToken = ct; result = !FailRemoval; break;
            case "web.download_torrent_from_url": result = "/tmp/torrent.torrent"; break;
            case "web.add_torrents": result = new object[] { new object[] { true, "ABCDEF1234567890" } }; break;
            case "web.update_ui":
                if (UpdateUiResponseOverride != null) return MockUtils.GetCannedResponse(UpdateUiResponseOverride);
                result = new { torrents = new Dictionary<string, object>() };
                break;
            default: error = new { message = "Unknown method", code = 2 }; break;
        }
        var response = MockUtils.GetCannedResponse(JsonSerializer.Serialize(new { id = 1, result, error }));
        if (method == "auth.login" && Authenticated)
        {
            var session = Guid.NewGuid().ToString("N");
            Sessions.TryAdd(session, true);
            response.Headers.TryAddWithoutValidation("Set-Cookie", $"_session_id={session}; Path={CookiePath}; HttpOnly");
        }
        return response;
    }
}
