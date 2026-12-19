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

using System.Buffers;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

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

        // The first pass recognizes network addresses in context. The second also masks
        // known dotted DNS names wherever they occur, including earlier in the snapshot.
        private const string ExportNetworkPattern = """
            \b[a-z][a-z0-9+.-]*://(?:\[[^\]\s]+\]|[^\s/\\?\#<>"'(){}\[\]])+
            | \\\\[\p{L}\p{N}_.-]+(?=\\)
            | \b(?:(?:host(?:name)?|remote(?:host|ip(?:address)?|address)|client(?:host|ip(?:address)?)|ip(?:address)?|server(?:name)?)[ \t]*[:=][ \t]*|(?:could[ \t]+not|failed[ \t]+to|unable[ \t]+to)[ \t]+resolve[ \t]+host[ \t]*:?[ \t]+)
              (?:\[[0-9a-f:.]+(?:%[\w.-]+)?\]|(?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4}(?:\.[0-9]{1,3}){0,3}(?:%[\w.-]+)?|[\p{L}\p{N}_.-]+)
            | \b(?:version|assemblyversion|fileversion|webapiversion)[ \t]*(?:[:=][ \t]*|[ \t]+)v?[0-9]+(?:\.[0-9]+){3}(?![\w.])
            | \[[0-9a-f:.]+(?:%[\w.-]+)?\]
            | (?<![\w.:])(?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4}(?:\.[0-9]{1,3}){0,3}(?:%[\w.-]+)?(?![\w:]|\.[\w])
            | (?<![\w.])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![\w]|\.[\w])
            | (?<![\w.:/\\-])[\p{L}\p{N}_][\p{L}\p{N}_.-]*:[0-9]{1,5}(?![\w.:])
            """;
        private const RegexOptions ExportRegexOptions = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant
            | RegexOptions.IgnorePatternWhitespace | RegexOptions.Compiled;
        private static readonly Regex ExportNetworkAddress = new(ExportNetworkPattern,
            ExportRegexOptions, TimeSpan.FromSeconds(10));
        private static readonly Regex ExportAddressOrKnownDns = new(ExportNetworkPattern +
            @" | (?<![\w.-])(?:[\p{L}\p{N}_-]+\.)+[\p{L}\p{N}_-]+\.?(?![\w.-])",
            ExportRegexOptions, TimeSpan.FromSeconds(10));

        private static readonly HashSet<string> ExportHostFields = new(StringComparer.OrdinalIgnoreCase)
        {
            "Host", "Hostname", "RemoteHost", "RemoteIp", "RemoteIpAddress", "RemoteAddress",
            "ClientHost", "ClientIp", "ClientIpAddress", "Ip", "IpAddress", "Server", "ServerName"
        };
        private static readonly HashSet<string> NonHostEndpointLabels = new(StringComparer.OrdinalIgnoreCase)
        {
            "Status", "StatusCode", "HttpStatus", "Duration", "DurationMs", "Count", "Id", "Line", "Position", "Port", "Version"
        };

        /// <summary>
        /// Anonymizes a seekable UTF-8 log snapshot into a caller-owned staging stream.
        /// The caller must publish the output only after this method succeeds. Both passes
        /// read exactly the original byte length and compare hashes before returning.
        /// </summary>
        public static async Task AnonymizeNetworkAddressesForExportAsync(Stream input, Stream output,
            CancellationToken cancellationToken = default)
        {
            var start = input.Position;
            var length = input.Length - start;
            var aliases = new ExportHostAliases();
            var originalHash = await ScanExportSnapshotAsync(input, length, (chunk, _) =>
            {
                DiscoverExportHosts(chunk.Span, aliases);
                return ValueTask.CompletedTask;
            }, cancellationToken);

            input.Position = start;
            using var writer = new StreamWriter(output, new UTF8Encoding(false), 64 * 1024, leaveOpen: true);
            var buffer = new StringBuilder(64 * 1024);
            var verificationHash = await ScanExportSnapshotAsync(input, length, async (chunk, token) =>
            {
                buffer.Clear();
                AppendAnonymizedChunk(chunk.Span, aliases, buffer);
                await writer.WriteAsync(buffer, token);
            }, cancellationToken);

            if (!originalHash.AsSpan().SequenceEqual(verificationHash))
                throw new IOException("The log changed while preparing the export.");

            await writer.FlushAsync(cancellationToken);
        }

        // Read fixed-size byte blocks and preserve the original line separators and UTF-8
        // BOM. Only a partial final line is carried forward. A long line may grow the
        // rented buffer, while normal daily logs use a constant-size incremental buffer.
        private static async Task<byte[]> ScanExportSnapshotAsync(Stream input, long length,
            Func<ReadOnlyMemory<char>, CancellationToken, ValueTask> processChunk, CancellationToken cancellationToken)
        {
            const int byteBufferSize = 64 * 1024;
            int maxChars = Encoding.UTF8.GetMaxCharCount(byteBufferSize);
            var bytes = ArrayPool<byte>.Shared.Rent(byteBufferSize);
            var chars = ArrayPool<char>.Shared.Rent(maxChars);
            var decoder = Encoding.UTF8.GetDecoder();
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            int buffered = 0;
            try
            {
                long remaining = length;
                while (remaining > 0)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    int count = await input.ReadAsync(bytes.AsMemory(0, (int)Math.Min(byteBufferSize, remaining)), cancellationToken);
                    if (count == 0) throw new EndOfStreamException("The log was truncated while preparing the export.");
                    remaining -= count;
                    hash.AppendData(bytes.AsSpan(0, count));

                    if (chars.Length - buffered < maxChars)
                    {
                        var grown = ArrayPool<char>.Shared.Rent(checked(buffered + maxChars));
                        chars.AsSpan(0, buffered).CopyTo(grown);
                        ArrayPool<char>.Shared.Return(chars, clearArray: true);
                        chars = grown;
                    }
                    buffered += decoder.GetChars(bytes.AsSpan(0, count), chars.AsSpan(buffered), flush: remaining == 0);
                    int ready = remaining == 0 ? buffered : chars.AsSpan(0, buffered).LastIndexOfAny('\r', '\n') + 1;
                    if (ready == 0) continue;

                    await processChunk(chars.AsMemory(0, ready), cancellationToken);
                    chars.AsSpan(ready, buffered - ready).CopyTo(chars);
                    buffered -= ready;
                }
                cancellationToken.ThrowIfCancellationRequested();
                return hash.GetHashAndReset();
            }
            finally
            {
                ArrayPool<byte>.Shared.Return(bytes, clearArray: true);
                ArrayPool<char>.Shared.Return(chars, clearArray: true);
            }
        }

        private static void DiscoverExportHosts(ReadOnlySpan<char> text, ExportHostAliases aliases)
        {
            foreach (var match in ExportNetworkAddress.EnumerateMatches(text))
            {
                var value = text.Slice(match.Index, match.Length);
                if (TryGetExportHost(value, out var address))
                    aliases.Remember(value.Slice(address.HostStart, address.HostLength));
            }
        }

        private static void AppendAnonymizedChunk(ReadOnlySpan<char> text, ExportHostAliases aliases, StringBuilder output)
        {
            int position = 0;
            var pattern = aliases.HasDnsNames ? ExportAddressOrKnownDns : ExportNetworkAddress;
            foreach (var match in pattern.EnumerateMatches(text))
            {
                var value = text.Slice(match.Index, match.Length);
                if (TryGetExportHost(value, out var address))
                {
                    output.Append(text[position..match.Index]);
                    output.Append(value[..address.PrefixLength]);
                    output.Append(aliases.GetKnown(value.Slice(address.HostStart, address.HostLength)));
                    output.Append(value[address.SuffixStart..]);
                }
                else if (aliases.TryGetKnownDns(value, out var alias))
                {
                    output.Append(text[position..match.Index]);
                    output.Append(alias);
                }
                else continue;

                position = match.Index + match.Length;
            }
            output.Append(text[position..]);
        }

        private readonly record struct ExportHostMatch(int HostStart, int HostLength, int PrefixLength, int SuffixStart);

        // Regex value matches do not allocate captures. Parse only the matched token's
        // spans, retaining its original scheme, field prefix, explicit port and punctuation.
        private static bool TryGetExportHost(ReadOnlySpan<char> value, out ExportHostMatch result)
        {
            int scheme = value.IndexOf("://", StringComparison.Ordinal);
            if (scheme >= 0)
            {
                int prefix = scheme + 3;
                var authority = value[prefix..].TrimEnd(",;".AsSpan());
                int hostStart = prefix + authority.LastIndexOf('@') + 1;
                var host = value[hostStart..(prefix + authority.Length)];
                int colon = host.LastIndexOf(':');
                int hostLength = host.Length;
                if (colon > 0 && (host.StartsWith("[") ? host.IndexOf(']') + 1 == colon : host.IndexOf(':') == colon)
                    && ushort.TryParse(host[(colon + 1)..], NumberStyles.None, CultureInfo.InvariantCulture, out _))
                    hostLength = colon;

                result = new(hostStart, hostLength, prefix, hostStart + hostLength);
                return true;
            }
            if (value.StartsWith(@"\\", StringComparison.Ordinal))
            {
                result = new(2, value.Length - 2, 2, value.Length);
                return true;
            }

            int separator = value.IndexOfAny(':', '=');
            if (separator >= 0 && ExportHostFields.GetAlternateLookup<ReadOnlySpan<char>>().Contains(value[..separator].TrimEnd()))
            {
                var fieldValue = value[(separator + 1)..].TrimStart();
                int hostStart = value.Length - fieldValue.Length;
                // A bare endpoint such as host:8080 is ambiguous with an explicit host
                // field. Preserve the numeric port when no separating whitespace exists.
                if (value[separator] != ':' || hostStart != separator + 1 ||
                    !ushort.TryParse(fieldValue, NumberStyles.None, CultureInfo.InvariantCulture, out _))
                {
                    result = new(hostStart, fieldValue.Length, hostStart, value.Length);
                    return true;
                }
            }
            if (value.StartsWith("could", StringComparison.OrdinalIgnoreCase) ||
                value.StartsWith("failed", StringComparison.OrdinalIgnoreCase) ||
                value.StartsWith("unable", StringComparison.OrdinalIgnoreCase))
            {
                int hostStart = value.LastIndexOfAny(' ', '\t') + 1;
                if (hostStart > 0)
                {
                    result = new(hostStart, value.Length - hostStart, hostStart, value.Length);
                    return true;
                }
            }

            var literal = value.StartsWith("[") && value.EndsWith("]") ? value[1..^1] : value;
            int scope = literal.IndexOf('%');
            // IPAddress.TryParse accepts abbreviated IPv4 such as 3.5. Those dotted
            // diagnostic values are not IPv4 literals under the export's matching policy.
            if (!literal.IsEmpty && (literal.IndexOf(':') >= 0 || literal.Count('.') == 3) &&
                IPAddress.TryParse(scope < 0 ? literal : literal[..scope], out _))
            {
                result = new(0, value.Length, 0, value.Length);
                return true;
            }

            int port = value.LastIndexOf(':');
            if (port > 0 && value[..port].IndexOf(':') < 0 &&
                value[(port + 1)..].Length is >= 1 and <= 5 && IsAsciiDecimal(value[(port + 1)..]) &&
                HasLetter(value[..port]) && !NonHostEndpointLabels.GetAlternateLookup<ReadOnlySpan<char>>().Contains(value[..port]))
            {
                result = new(0, port, 0, port);
                return true;
            }
            result = default;
            return false;
        }

        private static bool IsAsciiDecimal(ReadOnlySpan<char> value)
        {
            foreach (char c in value)
                if (!char.IsAsciiDigit(c)) return false;
            return true;
        }

        private static bool HasLetter(ReadOnlySpan<char> value)
        {
            foreach (char c in value)
                if (char.IsLetter(c)) return true;
            return false;
        }

        // Raw spellings avoid normalizing and allocating for every occurrence. A separate
        // canonical map unifies equivalent addresses and a DNS index handles dotted names.
        private sealed class ExportHostAliases
        {
            private readonly Dictionary<string, string> _raw = new(StringComparer.Ordinal);
            private readonly Dictionary<string, string> _canonical = new(StringComparer.Ordinal);
            private readonly Dictionary<string, string> _dns = new(StringComparer.OrdinalIgnoreCase);
            public bool HasDnsNames => _dns.Count > 0;

            public void Remember(ReadOnlySpan<char> host)
            {
                if (_raw.GetAlternateLookup<ReadOnlySpan<char>>().ContainsKey(host)) return;
                var raw = host.ToString();
                var canonical = NormalizeExportHost(raw, out bool isDns);
                if (!_canonical.TryGetValue(canonical, out var alias))
                {
                    alias = "[HOST-" + (_canonical.Count + 1).ToString(CultureInfo.InvariantCulture) + "]";
                    _canonical.Add(canonical, alias);
                }
                _raw.Add(raw, alias);
                if (isDns) _dns.TryAdd(canonical, alias);
            }

            public string GetKnown(ReadOnlySpan<char> host) =>
                _raw.GetAlternateLookup<ReadOnlySpan<char>>().TryGetValue(host, out var alias)
                    ? alias : throw new IOException("The log changed while preparing the export.");

            public bool TryGetKnownDns(ReadOnlySpan<char> name, out string? alias)
            {
                alias = null;
                if (name.IndexOf('.') < 0 || !HasLetter(name)) return false;
                name = name.TrimEnd('.');
                if (_dns.GetAlternateLookup<ReadOnlySpan<char>>().TryGetValue(name, out alias)) return true;
                foreach (char c in name)
                {
                    if (c <= 127) continue;
                    return _dns.TryGetValue(NormalizeExportHost(name.ToString(), out _), out alias);
                }
                return false;
            }
        }

        private static string NormalizeExportHost(string host, out bool isDns)
        {
            var bracketed = host.StartsWith('[');
            host = host.Trim('[', ']').TrimEnd('.');
            var scopeIndex = host.IndexOf('%');
            var address = scopeIndex < 0 ? host : host[..scopeIndex];
            if (IPAddress.TryParse(address, out var ip))
            {
                isDns = false;
                var normalized = (ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip).ToString();
                if (scopeIndex >= 0)
                {
                    var scope = host[(scopeIndex + 1)..];
                    if (bracketed && scope.StartsWith("25", StringComparison.Ordinal)) scope = scope[2..];
                    normalized += "%" + scope;
                }
                return normalized;
            }
            isDns = true;
            if (host.All(c => c <= 127)) return host.ToLowerInvariant();
            try
            {
                return new IdnMapping().GetAscii(host).ToLowerInvariant();
            }
            catch (ArgumentException)
            {
                return host.ToLowerInvariant();
            }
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
