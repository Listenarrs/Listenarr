/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

namespace Listenarr.Application.Security.Redaction
{
    public enum DiagnosticHttpRoute
    {
        IndexerApi,
        SabnzbdApi,
        TransmissionRpc,
        QbittorrentLogin,
        QbittorrentAdd,
        QbittorrentVersion,
        QbittorrentInfo,
        QbittorrentFiles,
        QbittorrentProperties,
        QbittorrentPreferences,
        QbittorrentDelete,
        QbittorrentSetCategory,
        QbittorrentForceStart,
        QbittorrentAddTrackers,
        DelugeRpc,
        NzbgetRpc,
        ProwlarrIndexers,
        ProwlarrTags,
        MamSearch,
        MamDetails
    }

    public static class LogRedaction
    {
        // Default secret environment keys we consider sensitive
        private static readonly string[] DefaultKeys =
        [
            "LISTENARR_API_KEY",
            "DISCORD_TOKEN",
            "PASSWORD",
            "SECRET",
            "API_KEY",
            "TOKEN"
        ];

        // Match the original text rather than repeatedly rewriting it. Overlapping secrets
        // (for example "abc" and "bcdef") must not leave a suffix behind after masking.
        public static string RedactText(string? text, IEnumerable<string?>? secretValues = null)
        {
            if (string.IsNullOrEmpty(text)) return string.Empty;

            int[]? matchEnds = null;
            foreach (var value in GetSecretRepresentations(secretValues))
            {
                var start = 0;
                while (start < text.Length)
                {
                    var index = text.IndexOf(value, start, StringComparison.OrdinalIgnoreCase);
                    if (index < 0) break;
                    matchEnds ??= new int[text.Length];
                    matchEnds[index] = Math.Max(matchEnds[index], index + value.Length);
                    start = index + 1;
                }
            }

            if (matchEnds == null) return text;

            var result = new System.Text.StringBuilder(text.Length);
            for (var index = 0; index < text.Length;)
            {
                var end = matchEnds[index];
                if (end == 0)
                {
                    result.Append(text[index++]);
                    continue;
                }

                // Extend over any overlapping match before emitting one placeholder.
                for (var next = index + 1; next < end; next++)
                    end = Math.Max(end, matchEnds[next]);

                result.Append("<redacted>");
                index = end;
            }

            return result.ToString();
        }

        // Known-secret matching is defense in depth for approved diagnostic fields, not
        // permission to log arbitrary third-party payloads. No secret catalog is retained.
        private static HashSet<string> GetSecretRepresentations(IEnumerable<string?>? secretValues)
        {
            var values = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var secret in (secretValues ?? Enumerable.Empty<string?>()).Concat(GetSensitiveValuesFromEnvironment()))
            {
                if (string.IsNullOrEmpty(secret)) continue;
                values.Add(secret);
                try
                {
                    var escaped = Uri.EscapeDataString(secret);
                    values.Add(escaped);
                    values.Add(Uri.EscapeDataString(escaped));
                    values.Add(System.Net.WebUtility.UrlEncode(secret));
                    values.Add(System.Text.Json.JsonEncodedText.Encode(secret).ToString());
                    values.Add(System.Text.Json.JsonEncodedText.Encode(secret,
                        System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping).ToString());
                }
                catch (Exception ex) when (ex is ArgumentException or UriFormatException)
                {
                    // The original literal is still registered if an encoder rejects it.
                }
            }

            values.Remove(string.Empty);
            return values;
        }

        // Mask environment dictionary values for logging. Caller can map StringDictionary to IEnumerable of keys/values.
        public static IDictionary<string, string> RedactEnvironment(IEnumerable<KeyValuePair<string, string>> env, IEnumerable<string>? sensitiveKeys = null)
        {
            sensitiveKeys ??= DefaultKeys;
            var set = new HashSet<string>(sensitiveKeys, StringComparer.OrdinalIgnoreCase);
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in env.Where(kv => kv.Key != null))
            {
                result[kv.Key] = set.Contains(kv.Key) ? "<redacted>" : kv.Value ?? string.Empty;
            }

            return result;
        }

        // Collect sensitive values from environment variables declared in DefaultKeys.
        public static IEnumerable<string> GetSensitiveValuesFromEnvironment()
        {
            var vals = new List<string>();
            foreach (var k in DefaultKeys)
            {
                try
                {
                    var v = Environment.GetEnvironmentVariable(k);
                    if (!string.IsNullOrEmpty(v)) vals.Add(v!);
                }
                catch (Exception caughtEx_2) when (caughtEx_2 is not OperationCanceledException && caughtEx_2 is not OutOfMemoryException && caughtEx_2 is not StackOverflowException)
                {
                    System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
                }
            }

            return vals;
        }

        // URLs are diagnostic representations only. Never use them to construct requests.
        // Unknown paths, query names and values may contain bearer credentials.
        public static string SanitizeUrl(string? url, IEnumerable<string?>? secretValues = null)
        {
            if (string.IsNullOrWhiteSpace(url)) return "[empty-url]";
            if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)
                || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
                return "[invalid-url]";

            var portSuffix = uri.IsDefaultPort ? string.Empty : $":{uri.Port}";
            var origin = $"{uri.Scheme}://{uri.Host}{portSuffix}";
            string dnsOrigin;
            try
            {
                dnsOrigin = $"{uri.Scheme}://{uri.IdnHost}{portSuffix}";
            }
            catch (UriFormatException)
            {
                return "[invalid-url]";
            }
            var authorityStart = url.IndexOf("://", StringComparison.Ordinal);
            if (authorityStart < 0) return "[redacted-url]";
            var authorityEnd = url.IndexOfAny(['/', '\\', '?', '#'], authorityStart + 3);
            if (authorityEnd < 0) authorityEnd = url.Length;

            // Check both the original boundary and normalized host. A secret crossing the
            // authority/path boundary must not expose its prefix in the diagnostic origin.
            foreach (var value in GetSecretRepresentations(secretValues))
            {
                var index = url.IndexOf(value, StringComparison.OrdinalIgnoreCase);
                if ((index >= 0 && index < authorityEnd)
                    || origin.Contains(value, StringComparison.OrdinalIgnoreCase)
                    || dnsOrigin.Contains(value, StringComparison.OrdinalIgnoreCase))
                    return "[redacted-url]";
            }

            return origin;
        }

        // Route names come from the integration code, not from the configured URL.
        public static string SanitizeEndpointUrl(string? url, DiagnosticHttpRoute route,
            IEnumerable<string?>? secretValues = null)
        {
            var origin = SanitizeUrl(url, secretValues);
            if (origin.StartsWith('[') || !Uri.TryCreate(url, UriKind.Absolute, out var uri))
                return origin;

            var knownPath = route switch
            {
                DiagnosticHttpRoute.IndexerApi or DiagnosticHttpRoute.SabnzbdApi => "/api",
                DiagnosticHttpRoute.TransmissionRpc => "/transmission/rpc",
                DiagnosticHttpRoute.QbittorrentLogin => "/api/v2/auth/login",
                DiagnosticHttpRoute.QbittorrentAdd => "/api/v2/torrents/add",
                DiagnosticHttpRoute.QbittorrentVersion => "/api/v2/app/version",
                DiagnosticHttpRoute.QbittorrentInfo => "/api/v2/torrents/info",
                DiagnosticHttpRoute.QbittorrentFiles => "/api/v2/torrents/files",
                DiagnosticHttpRoute.QbittorrentProperties => "/api/v2/torrents/properties",
                DiagnosticHttpRoute.QbittorrentPreferences => "/api/v2/app/preferences",
                DiagnosticHttpRoute.QbittorrentDelete => "/api/v2/torrents/delete",
                DiagnosticHttpRoute.QbittorrentSetCategory => "/api/v2/torrents/setCategory",
                DiagnosticHttpRoute.QbittorrentForceStart => "/api/v2/torrents/setForceStart",
                DiagnosticHttpRoute.QbittorrentAddTrackers => "/api/v2/torrents/addTrackers",
                DiagnosticHttpRoute.DelugeRpc => "/json",
                DiagnosticHttpRoute.NzbgetRpc => "/xmlrpc",
                DiagnosticHttpRoute.ProwlarrIndexers => "/api/v1/indexer",
                DiagnosticHttpRoute.ProwlarrTags => "/api/v1/tag",
                DiagnosticHttpRoute.MamSearch => "/tor/js/loadSearchJSONbasic.php",
                DiagnosticHttpRoute.MamDetails => "/tor/js/loadTorrentJSONBasic.php",
                _ => null
            };
            if (knownPath != null && uri.AbsolutePath.Equals(knownPath, StringComparison.OrdinalIgnoreCase))
                return origin + knownPath;
            if (knownPath != null && uri.AbsolutePath.EndsWith(knownPath, StringComparison.OrdinalIgnoreCase))
                return origin + "/<redacted>" + knownPath;
            return origin + "/<redacted>";
        }

        private static readonly HashSet<string> KnownWebhookHosts = new(StringComparer.OrdinalIgnoreCase)
        {
            "discord.com", "discordapp.com", "hooks.slack.com", "api.telegram.org",
            "api.pushover.net", "api.pushbullet.com", "ntfy.sh"
        };

        // Provider routes are fixed templates, not a copy of the input path. Generic and
        // unfamiliar destinations may carry capabilities in their authorities as well as paths.
        public static string SanitizeWebhookUrl(string? url, IEnumerable<string?>? secretValues = null)
        {
            var origin = SanitizeUrl(url, secretValues);
            if (origin.StartsWith('[')
                || !Uri.TryCreate(url, UriKind.Absolute, out var uri))
                return origin;

            var host = uri.IdnHost.TrimEnd('.');
            if (!KnownWebhookHosts.Contains(host))
                return "[webhook destination omitted]";

            var path = uri.AbsolutePath;
            if ((host.Equals("discord.com", StringComparison.OrdinalIgnoreCase)
                || host.Equals("discordapp.com", StringComparison.OrdinalIgnoreCase))
                && path.StartsWith("/api/webhooks/", StringComparison.OrdinalIgnoreCase))
                return origin + "/api/webhooks/<redacted>/<redacted>";
            if (host.Equals("hooks.slack.com", StringComparison.OrdinalIgnoreCase)
                && path.StartsWith("/services/", StringComparison.OrdinalIgnoreCase))
                return origin + "/services/<redacted>/<redacted>/<redacted>";
            if (host.Equals("api.telegram.org", StringComparison.OrdinalIgnoreCase)
                && path.StartsWith("/bot", StringComparison.OrdinalIgnoreCase)
                && path.EndsWith("/sendMessage", StringComparison.OrdinalIgnoreCase))
                return origin + "/bot<redacted>/sendMessage";
            if (host.Equals("api.pushover.net", StringComparison.OrdinalIgnoreCase)
                && path.Equals("/1/messages.json", StringComparison.OrdinalIgnoreCase))
                return origin + "/1/messages.json";
            if (host.Equals("api.pushbullet.com", StringComparison.OrdinalIgnoreCase)
                && path.Equals("/v2/pushes", StringComparison.OrdinalIgnoreCase))
                return origin + "/v2/pushes";
            return origin;
        }

        // Sanitize user-provided text for logging (prevent log injection)
        public static string SanitizeText(string? text, int maxLength = 200)
        {
            if (string.IsNullOrWhiteSpace(text))
                return "[empty]";

            // Remove newlines and carriage returns to prevent log injection
            var sanitized = text
                .Replace('\n', ' ')
                .Replace('\r', ' ')
                .Replace('\t', ' ');

            // Trim and truncate to prevent log flooding
            sanitized = sanitized.Trim();
            if (sanitized.Length > maxLength)
            {
                sanitized = sanitized.Substring(0, maxLength) + "...";
            }

            return sanitized;
        }

        // Sanitize file path for logging (show only filename, not full path)
        public static string SanitizeFilePath(string? path)
        {
            if (string.IsNullOrWhiteSpace(path))
                return "[empty-path]";

            try
            {
                return System.IO.Path.GetFileName(path);
            }
            catch (Exception caughtEx_4) when (caughtEx_4 is not OperationCanceledException && caughtEx_4 is not OutOfMemoryException && caughtEx_4 is not StackOverflowException)
            {
                return "[invalid-path]";
            }
        }
    }
}
