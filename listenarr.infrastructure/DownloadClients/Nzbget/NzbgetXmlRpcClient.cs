/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using System.Globalization;
using System.Net.Http.Headers;
using System.Text;
using System.Xml.Linq;

namespace Listenarr.Infrastructure.DownloadClients.Nzbget
{
    internal sealed record NzbgetXmlRpcRequest
    {
        public required DownloadClientConfiguration Client { get; init; }
        public required string MethodName { get; init; }
        public IReadOnlyList<object> Parameters { get; init; } = [];
    }

    internal sealed class NzbgetXmlRpcClient
    {
        private readonly IHttpClientFactory _httpClientFactory;
        private readonly string _clientType;

        public NzbgetXmlRpcClient(IHttpClientFactory httpClientFactory, string clientType)
        {
            _httpClientFactory = httpClientFactory;
            _clientType = clientType;
        }

        public Task<XElement> CallAsync(DownloadClientConfiguration client, string methodName, params object[] parameters)
        {
            return CallAsync(
                new NzbgetXmlRpcRequest
                {
                    Client = client,
                    MethodName = methodName,
                    Parameters = parameters
                },
                CancellationToken.None);
        }

        internal async Task<XElement> CallAsync(
            NzbgetXmlRpcRequest request,
            CancellationToken cancellationToken)
        {
            var client = request.Client;
            var baseUrl = DownloadClientUriBuilder.BuildUri(client, "/xmlrpc").ToString();
            var httpClient = _httpClientFactory.CreateClient(_clientType);

            var methodCall = new XElement("methodCall",
                new XElement("methodName", request.MethodName),
                new XElement("params",
                    request.Parameters.Select(p => new XElement("param", new XElement("value", SerializeValue(p))))
                )
            );

            var xmlContent = $"<?xml version=\"1.0\"?>\n{methodCall}";
            var content = new StringContent(xmlContent, Encoding.UTF8, "text/xml");

            using var httpRequest = new HttpRequestMessage(HttpMethod.Post, baseUrl) { Content = content };
            HttpDiagnosticContext.ForNzbget(request.MethodName, baseUrl, [client.Username, client.Password]).Apply(httpRequest);
            var authHeader = BuildAuthHeader(client);
            if (authHeader != null)
            {
                httpRequest.Headers.Authorization = authHeader;
            }

            using var response = await httpClient.SendAsync(httpRequest, cancellationToken);
            var responseBody = await response.Content.ReadAsStringAsync(cancellationToken);

            if (!response.IsSuccessStatusCode)
            {
                throw new HttpRequestException($"NZBGet XML-RPC error: {response.StatusCode}.", null, response.StatusCode);
            }

            XDocument doc;
            try
            {
                doc = XDocument.Parse(responseBody);
            }
            catch (System.Xml.XmlException ex)
            {
                throw new System.Xml.XmlException("NZBGet returned invalid XML.", null, ex.LineNumber, ex.LinePosition);
            }
            var fault = doc.Root?.Element("fault");
            if (fault != null)
            {
                var code = fault.Descendants("member").FirstOrDefault(member => member.Element("name")?.Value == "faultCode")?.Element("value")?.Value;
                var safeCode = int.TryParse(code, NumberStyles.Integer, CultureInfo.InvariantCulture, out var numericCode) ? numericCode.ToString(CultureInfo.InvariantCulture) : "unknown";
                throw new Exception($"NZBGet XML-RPC fault (code={safeCode}).");
            }

            var root = doc.Root;
            var parameters = root?.Element("params");
            var parameter = parameters?.Element("param");
            var value = parameter?.Element("value");
            if (root?.Name != "methodResponse" || root.Elements().Count() != 1 ||
                parameters?.Elements().Count() != 1 || parameter?.Elements().Count() != 1 || value == null ||
                new[] { root, parameters, parameter }.Any(element => element!.Nodes().OfType<XText>().Any(text => !string.IsNullOrWhiteSpace(text.Value))))
            {
                throw new InvalidOperationException("Invalid or ambiguous XML-RPC response.");
            }
            return value;
        }

        private static XElement SerializeValue(object value)
        {
            return value switch
            {
                string s => new XElement("string", s),
                int i => new XElement("i4", i),
                bool b => new XElement("boolean", b ? "1" : "0"),
                double d => new XElement("double", d.ToString(CultureInfo.InvariantCulture)),
                int[] arr => new XElement("array",
                    new XElement("data",
                        arr.Select(item => new XElement("value", new XElement("i4", item)))
                    )
                ),
                object[] arr => new XElement("array",
                    new XElement("data",
                        arr.Select(item => new XElement("value", SerializeValue(item)))
                    )
                ),
                Dictionary<string, object> dict => new XElement("struct",
                    dict.Select(kvp => new XElement("member",
                        new XElement("name", kvp.Key),
                        new XElement("value", SerializeValue(kvp.Value))
                    ))
                ),
                _ => new XElement("string", value.ToString() ?? string.Empty)
            };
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
