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
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Transmission
{
    internal sealed class TransmissionRpcClient
    {
        private static readonly JsonSerializerOptions s_rpcJsonOptions = new()
        {
            Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping
        };

        private readonly IHttpClientFactory _httpClientFactory;
        private readonly string _clientType;
        private readonly ILogger _logger;

        public TransmissionRpcClient(IHttpClientFactory httpClientFactory, string clientType, ILogger logger)
        {
            _httpClientFactory = httpClientFactory;
            _clientType = clientType;
            _logger = logger;
        }

        public async Task<JsonElement> InvokeAsync(
            DownloadClientConfiguration client,
            object payload,
            CancellationToken ct,
            bool allowDuplicateProperties = true, string? diagnosticMethod = null)
        {
            var httpClient = _httpClientFactory.CreateClient(_clientType);
            var baseUrl = BuildBaseUrl(client);
            var serializedPayload = JsonSerializer.Serialize(payload, s_rpcJsonOptions);
            string? sessionId = null;

            var operation = diagnosticMethod switch
            {
                "torrent-add" => HttpDiagnosticOperation.TransmissionTorrentAdd,
                "torrent-get" => HttpDiagnosticOperation.TransmissionTorrentGet,
                "torrent-remove" => HttpDiagnosticOperation.TransmissionTorrentRemove,
                "session-get" => HttpDiagnosticOperation.TransmissionSessionGet,
                _ => HttpDiagnosticOperation.TransmissionOther
            };
            var diagnostic = HttpDiagnosticContext.Create(operation, baseUrl, [client.Username, client.Password]);
            var destination = diagnostic.Destination;
            _logger.LogDebug("Transmission RPC request to {Url} Method={RpcMethod} AuthenticationConfigured={AuthenticationConfigured}",
                destination, diagnostic.Operation, !string.IsNullOrEmpty(client.Username));

            for (var attempt = 0; attempt < 2; attempt++)
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, baseUrl)
                {
                    Content = new StringContent(serializedPayload, Encoding.UTF8, "application/json")
                };

                diagnostic.Apply(request);
                _logger.LogTrace("Transmission RPC attempt {Attempt} SessionIdentifierPresent={SessionIdentifierPresent}",
                    attempt + 1, !string.IsNullOrEmpty(sessionId));

                if (!string.IsNullOrEmpty(sessionId))
                {
                    request.Headers.Add("X-Transmission-Session-Id", sessionId);
                    _logger.LogDebug("Using Transmission session identifier");
                }

                var authHeader = BuildAuthHeader(client);
                if (authHeader != null)
                {
                    request.Headers.Authorization = authHeader;
                }

                using var response = await httpClient.SendAsync(request, ct);
                var body = await response.Content.ReadAsStringAsync(ct);

                if (response.StatusCode == HttpStatusCode.Conflict && attempt == 0 && response.Headers.TryGetValues("X-Transmission-Session-Id", out var values))
                {
                    sessionId = values.FirstOrDefault();
                    _logger.LogDebug("Received 409 Conflict; retrying with a session identifier");
                    continue;
                }

                if (!response.IsSuccessStatusCode)
                {
                    _logger.LogWarning("Transmission returned {StatusCode} (content omitted)", response.StatusCode);
                    throw new HttpRequestException($"Transmission returned {response.StatusCode}.", null, response.StatusCode);
                }

                _logger.LogDebug("Transmission RPC response ({StatusCode}, length={Length})", response.StatusCode, body.Length);

                if (string.IsNullOrWhiteSpace(body))
                {
                    _logger.LogWarning("Transmission returned empty response body");
                    using var emptyDoc = JsonDocument.Parse("{}");
                    return emptyDoc.RootElement.Clone();
                }

                var trimmedBody = body.TrimStart();
                if (trimmedBody.Length > 0 && trimmedBody[0] != '{' && trimmedBody[0] != '[')
                {
                    _logger.LogWarning("Transmission RPC returned a non-JSON response (content omitted)");
                    throw new HttpRequestException("Transmission RPC endpoint returned a non-JSON response. Verify the host and port point to the Transmission RPC endpoint (default port 9091).");
                }

                try
                {
                    using var doc = JsonDocument.Parse(body, new JsonDocumentOptions { AllowDuplicateProperties = allowDuplicateProperties });
                    return doc.RootElement.Clone();
                }
                catch (JsonException ex)
                {
                    _logger.LogWarning("Transmission RPC JSON invalid: Line={Line} Position={Position}", ex.LineNumber, ex.BytePositionInLine);
                    // Parser paths may contain credential-bearing property names from the response.
                    throw new HttpRequestException("Transmission RPC endpoint returned invalid JSON.");
                }
            }

            throw new InvalidOperationException("Transmission did not supply a session identifier after retrying.");
        }

        private static string BuildBaseUrl(DownloadClientConfiguration client)
        {
            var rpcPath = "/transmission/rpc";
            if (client.Settings?.TryGetValue("urlBase", out var urlBaseObj) is true)
            {
                var custom = urlBaseObj?.ToString()?.Trim();
                if (!string.IsNullOrEmpty(custom))
                {
                    rpcPath = custom.StartsWith('/') ? custom : "/" + custom;
                }
            }
            return DownloadClientUriBuilder.BuildUri(client, rpcPath).ToString();
        }

        private static AuthenticationHeaderValue? BuildAuthHeader(DownloadClientConfiguration client)
        {
            if (string.IsNullOrWhiteSpace(client.Username))
            {
                return null;
            }

            var credentials = Convert.ToBase64String(Encoding.UTF8.GetBytes($"{client.Username}:{client.Password}"));
            return new AuthenticationHeaderValue("Basic", credentials);
        }
    }
}
