/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Deluge
{
    internal sealed class DelugeRpcClient
    {
        internal const string InvalidLabelMessage = "Deluge labels must contain only lowercase letters, numbers, '.', '_' or '-'.";
        internal const string MissingLabelPluginMessage = "Enable the Label plugin in Deluge before using a category, or clear the category in Listenarr.";

        private readonly IHttpClientFactory _httpClientFactory;
        private readonly string _clientType;
        private readonly ILogger _logger;

        public DelugeRpcClient(IHttpClientFactory httpClientFactory, string clientType, ILogger logger)
        {
            _httpClientFactory = httpClientFactory ?? throw new ArgumentNullException(nameof(httpClientFactory));
            _clientType = clientType ?? throw new ArgumentNullException(nameof(clientType));
            _logger = logger ?? throw new ArgumentNullException(nameof(logger));
        }

        public async Task<JsonElement> InvokeAsync(
            DownloadClientConfiguration client,
            string method,
            object[] parameters,
            CancellationToken ct)
        {
            using var http = _httpClientFactory.CreateClient(_clientType);
            // Handler pools outlive scopes, and cookies do not distinguish TCP ports.
            // Keep authentication private to this operation, including concurrent clients.
            var cookies = new CookieContainer();
            await AuthenticateAsync(http, cookies, client, ct);
            await EnsureDaemonConnectedAsync(http, cookies, client, ct);
            return await SendRequestAsync(http, cookies, client, method, parameters, ct);
        }

        public async Task EnsureLabelAsync(DownloadClientConfiguration client, string? label, CancellationToken ct, bool create = true)
        {
            if (string.IsNullOrWhiteSpace(label))
            {
                return;
            }

            if (!Regex.IsMatch(label, @"\A[a-z0-9_.-]+\z", RegexOptions.CultureInvariant))
            {
                throw new DownloadClientSubmissionException(InvalidLabelMessage);
            }

            var plugins = await InvokeAsync(client, "core.get_enabled_plugins", [], ct);
            if (plugins.ValueKind != JsonValueKind.Array || !plugins.EnumerateArray().Any(p => p.GetString() == "Label"))
            {
                throw new DownloadClientSubmissionException(MissingLabelPluginMessage);
            }

            if (!create || await LabelExistsAsync(client, label, ct))
            {
                return;
            }

            try
            {
                await InvokeAsync(client, "label.add", [label], ct);
            }
            catch (InvalidOperationException)
            {
                // Another submission may have created the same label after our read.
                if (!await LabelExistsAsync(client, label, ct))
                {
                    throw;
                }
            }
        }

        private async Task<bool> LabelExistsAsync(DownloadClientConfiguration client, string label, CancellationToken ct)
        {
            var labels = await InvokeAsync(client, "label.get_labels", [], ct);
            return labels.ValueKind == JsonValueKind.Array && labels.EnumerateArray().Any(l => l.GetString() == label);
        }

        private async Task AuthenticateAsync(HttpClient http, CookieContainer cookies, DownloadClientConfiguration client, CancellationToken ct)
        {
            var res = await SendRequestAsync(http, cookies, client, "auth.login", [client.Password ?? string.Empty], ct);
            if (res.ValueKind != JsonValueKind.True)
            {
                throw new UnauthorizedAccessException("Failed to authenticate with Deluge Web UI");
            }
        }

        private async Task EnsureDaemonConnectedAsync(HttpClient http, CookieContainer cookies, DownloadClientConfiguration client, CancellationToken ct)
        {
            var connected = await SendRequestAsync(http, cookies, client, "web.connected", [], ct);
            if (connected.ValueKind == JsonValueKind.True)
            {
                return;
            }

            var hosts = await SendRequestAsync(http, cookies, client, "web.get_hosts", [], ct);
            if (hosts.ValueKind != JsonValueKind.Array || hosts.GetArrayLength() == 0)
            {
                throw new InvalidOperationException("Deluge Web is not connected to a daemon and no daemon hosts are configured");
            }

            string? hostId = null;
            foreach (var host in hosts.EnumerateArray())
            {
                if (host.ValueKind == JsonValueKind.Array && host.GetArrayLength() > 0)
                {
                    hostId = host[0].GetString();
                    if (!string.IsNullOrWhiteSpace(hostId))
                    {
                        break;
                    }
                }
            }

            if (string.IsNullOrWhiteSpace(hostId))
            {
                throw new InvalidOperationException("Deluge Web returned no daemon host id");
            }

            await SendRequestAsync(http, cookies, client, "web.connect", [hostId], ct);
        }

        private async Task<JsonElement> SendRequestAsync(
            HttpClient http,
            CookieContainer cookies,
            DownloadClientConfiguration client,
            string method,
            object[] parameters,
            CancellationToken ct)
        {
            var payload = JsonSerializer.Serialize(new { method, @params = parameters, id = 1 });
            using var content = new ByteArrayContent(Encoding.UTF8.GetBytes(payload));
            content.Headers.ContentType = new MediaTypeHeaderValue("application/json");

            var url = BuildBaseUrl(client);
            using var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = content };
            var diagnostic = HttpDiagnosticContext.ForDeluge(method, url, [client.Username, client.Password]);
            diagnostic.Apply(request);
            _logger.LogTrace("Deluge RPC: Operation={Operation} Destination={Destination} ParameterCount={ParameterCount}", diagnostic.Operation, diagnostic.Destination, parameters.Length);
            var cookie = cookies.GetCookieHeader(new Uri(url));
            if (cookie.Length > 0) request.Headers.TryAddWithoutValidation("Cookie", cookie);
            using var response = await http.SendAsync(request, ct);
            if (response.Headers.TryGetValues("Set-Cookie", out var sessionCookies))
            {
                foreach (var sessionCookie in sessionCookies) cookies.SetCookies(new Uri(url), sessionCookie);
            }

            if (response.StatusCode == HttpStatusCode.Unauthorized || response.StatusCode == HttpStatusCode.Forbidden)
            {
                throw new UnauthorizedAccessException("Deluge rejected the request");
            }

            response.EnsureSuccessStatusCode();

            var responseBody = await response.Content.ReadAsStringAsync(ct);
            JsonDocument parsed;
            try
            {
                parsed = JsonDocument.Parse(responseBody);
            }
            catch (JsonException ex)
            {
                _logger.LogWarning("Deluge RPC JSON invalid: Line={Line} Position={Position}", ex.LineNumber, ex.BytePositionInLine);
                throw new JsonException("Deluge returned invalid RPC JSON.", null, ex.LineNumber, ex.BytePositionInLine);
            }
            using var doc = parsed;

            if (doc.RootElement.TryGetProperty("error", out var error) && error.ValueKind != JsonValueKind.Null)
            {
                int? code = error.ValueKind == JsonValueKind.Object && error.TryGetProperty("code", out var codeElement)
                    && codeElement.ValueKind == JsonValueKind.Number && codeElement.TryGetInt32(out var numericCode) ? numericCode : null;
                _logger.LogWarning("Deluge RPC rejected: Operation={Operation} ErrorCode={ErrorCode}", diagnostic.Operation, code);
                throw new InvalidOperationException($"Deluge JSON-RPC error calling {diagnostic.Operation} (code={code?.ToString() ?? "unknown"}).");
            }

            if (doc.RootElement.TryGetProperty("result", out var result))
            {
                return result.Clone();
            }

            return default;
        }

        private static string BuildBaseUrl(DownloadClientConfiguration client)
        {
            var urlBase = GetSetting(client, "urlBase") ?? GetSetting(client, "UrlBase") ?? string.Empty;
            urlBase = urlBase.Trim().Trim('/');
            return DownloadClientUriBuilder.BuildUri(client, $"/{(urlBase.Length == 0 ? string.Empty : urlBase + "/")}json").ToString();
        }

        private static string? GetSetting(DownloadClientConfiguration c, string key) =>
            c.Settings != null && c.Settings.TryGetValue(key, out var v) ? v?.ToString() : null;
    }
}
