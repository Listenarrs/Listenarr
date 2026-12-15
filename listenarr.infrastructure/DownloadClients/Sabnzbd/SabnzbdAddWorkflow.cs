/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Text.Json;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.DownloadClients.Sabnzbd
{
    internal sealed class SabnzbdAddWorkflow(
        IHttpClientFactory httpFactory,
        SabnzbdRequestBuilder requestBuilder,
        ILogger<SabnzbdAdapter> logger,
        string clientType)
    {
        public async Task<DownloadClientSubmissionResult> AddAsync(
            DownloadClientConfiguration client,
            PreparedDownloadSubmission submission,
            CancellationToken ct = default)
        {
            if (client == null) throw new ArgumentNullException(nameof(client));
            if (submission is not PreparedUsenetSubmission usenet)
                throw new DownloadClientSubmissionException("SABnzbd requires a prepared Usenet submission.");

            try
            {
                var requestContext = requestBuilder.CreateContext(client);
                if (!requestContext.HasApiKey)
                    throw new Exception("SABnzbd API key not configured");

                logger.LogInformation("Sending prepared NZB to SABnzbd: {Title} from {Source}", LogRedaction.SanitizeText(usenet.Title), LogRedaction.SanitizeText(usenet.Source));

                var queryParams = SabnzbdAddRequestPlanner.BuildFileQueryParams(client, usenet.Title);
                var requestUrl = requestBuilder.BuildUrl(requestContext, queryParams);

                var diagnostic = HttpDiagnosticContext.Create(HttpDiagnosticOperation.SabnzbdAddFile, requestUrl, [requestContext.ApiKey]);
                var destination = diagnostic.Destination;
                logger.LogDebug("SABnzbd submission: {Url} Mode=addfile ApiKeyConfigured={ApiKeyConfigured} FileSize={FileSize}",
                    destination, requestContext.HasApiKey, usenet.NzbBytes.Length);

                var http = httpFactory.CreateClient(clientType);
                using var multipart = new MultipartFormDataContent();
                var fileContent = new ByteArrayContent(usenet.NzbBytes);
                fileContent.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/x-nzb");
                multipart.Add(fileContent, "name", usenet.FileName);
                using var request = new HttpRequestMessage(HttpMethod.Post, requestUrl) { Content = multipart };
                diagnostic.Apply(request);
                var response = await http.SendAsync(request, ct);
                var responseContent = await response.Content.ReadAsStringAsync(ct);

                if (!response.IsSuccessStatusCode)
                {
                    logger.LogError("SABnzbd returned error status {Status} (content omitted)", response.StatusCode);
                    throw new Exception($"SABnzbd returned status {response.StatusCode}.");
                }

                if (string.IsNullOrWhiteSpace(responseContent))
                {
                    logger.LogWarning("SABnzbd returned empty response body when adding NZB: {Url}", destination);
                    throw new DownloadClientSubmissionException("SABnzbd returned an empty submission response.");
                }

                var jsonDoc = JsonDocument.Parse(responseContent);
                var root = jsonDoc.RootElement;

                if (root.TryGetProperty("error", out var errorElement))
                {
                    var errorMsg = errorElement.GetString();
                    if (!string.IsNullOrEmpty(errorMsg))
                        throw new Exception("SABnzbd reported a submission error.");
                }

                if (root.TryGetProperty("nzo_ids", out var nzoIds) && nzoIds.ValueKind == JsonValueKind.Array)
                {
                    var firstId = nzoIds.EnumerateArray().FirstOrDefault();
                    var downloadId = firstId.GetString() ?? Guid.NewGuid().ToString();
                    logger.LogInformation("Successfully added NZB to SABnzbd with ID: {DownloadId}", LogRedaction.SanitizeText(downloadId));
                    return new DownloadClientSubmissionResult(downloadId);
                }

                throw new DownloadClientSubmissionException("SABnzbd did not return a verified queue identifier.");
            }
            catch (JsonException ex)
            {
                logger.LogWarning("SABnzbd submission JSON invalid: Line={Line} Position={Position}", ex.LineNumber, ex.BytePositionInLine);
                throw new DownloadClientSubmissionException("SABnzbd returned invalid submission JSON.");
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                logger.LogError("Failed to send NZB to SABnzbd ({ExceptionType})", ex.GetType().Name);
                throw;
            }
        }
    }
}
