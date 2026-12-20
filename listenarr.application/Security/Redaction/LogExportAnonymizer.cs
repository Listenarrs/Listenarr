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
    public static class LogExportAnonymizer
    {
        // The first pass recognizes network addresses in context. The second also masks
        // known dotted DNS names wherever they occur, including earlier in the snapshot.
        private static readonly string ExportNetworkPattern = """
            \b[a-z][a-z0-9+.-]*://(?:\[[^\]\s]+\]|[^\s/\\?\#<>"{}\[\]])+(?:[/\\?\#](?:<redacted>|[^\s<>"])* )?
            | \bkey(?:[ \t]+id)?[ \t]+\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}
            | \bmagnet:\?[^\s<>"]+
            | [?&]
            """ + BuildCredentialQueryNamePattern() + """
            =[^\s&<>"]*
            | \\\\[\p{L}\p{N}_.-]+(?=\\)
            | \b(?:(?:host(?:name)?|remote(?:host|ip(?:address)?|address)|client(?:host|ip(?:address)?)|ip(?:address)?|server(?:name)?)[ \t]*[:=][ \t]*|(?:could[ \t]+not|failed[ \t]+to|unable[ \t]+to)[ \t]+resolve[ \t]+host[ \t]*:?[ \t]+)
              (?:\[[0-9a-f:.]+(?:%[\w.-]+)?\]|(?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4}(?:\.[0-9]{1,3}){0,3}(?:%[\w.-]+)?|[\p{L}\p{N}_.-]+)
            | \b(?:version|assemblyversion|fileversion|webapiversion)[ \t]*(?:[:=][ \t]*|[ \t]+)v?[0-9]+(?:\.[0-9]+){3}(?![\w.])
            | \[[0-9a-f:.]+(?:%[\w.-]+)?\]
            | (?<![\w.:])(?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4}(?:\.[0-9]{1,3}){0,3}(?:%[\w.-]+)?(?![\w:]|\.[\w])
            | (?<![\w.])(?:[0-9]{1,3}\.){3}[0-9]{1,3}(?![\w]|\.[\w])
            | (?<![\w.:/\\-])[\p{L}\p{N}_][\p{L}\p{N}_.-]*:[0-9]{1,5}(?![\w.:])
            """;

        // Match plain and percent-encoded spellings of the same known query names.
        // Expanding only these names keeps unrelated parameters available for host aliasing.
        private static string BuildCredentialQueryNamePattern()
        {
            string[] names =
            [
                "apikey", "api_key", "api-key",
                "xapikey", "xapi_key", "xapi-key",
                "x_apikey", "x_api_key", "x_api-key",
                "x-apikey", "x-api_key", "x-api-key",
                "accesstoken", "access_token", "access-token",
                "token", "passkey", "password", "secret", "auth", "key", "sig", "signature"
            ];
            return "(?:" + string.Join("|", names.Select(name =>
                string.Concat(name.Select(EncodeQueryNameCharacter)))) + ")";
        }

        private static string EncodeQueryNameCharacter(char character)
        {
            var literal = Regex.Escape(character.ToString());
            return char.IsAsciiLetterLower(character)
                ? $"(?:{literal}|%{(int)character:X2}|%{(int)char.ToUpperInvariant(character):X2})"
                : $"(?:{literal}|%{(int)character:X2})";
        }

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

        private static readonly HashSet<string> SafeExportPaths = new(StringComparer.OrdinalIgnoreCase)
        {
            "/", "/api", "/json", "/xmlrpc", "/transmission/rpc", "/api/v1/indexer", "/api/v1/tag",
            "/api/v2/auth/login", "/api/v2/torrents/add", "/api/v2/app/version", "/api/v2/torrents/info",
            "/api/v2/torrents/files", "/api/v2/torrents/properties", "/api/v2/app/preferences",
            "/api/v2/torrents/delete", "/api/v2/torrents/setCategory", "/api/v2/torrents/setForceStart",
            "/api/v2/torrents/addTrackers", "/tor/js/loadSearchJSONbasic.php", "/tor/js/loadTorrentJSONBasic.php",
            "/1/messages.json", "/v2/pushes", "/api/webhooks/<redacted>/<redacted>",
            "/services/<redacted>/<redacted>/<redacted>", "/bot<redacted>/sendMessage", "/<redacted>"
        };

        /// <summary>
        /// Anonymizes a seekable UTF-8 log snapshot into a caller-owned staging stream.
        /// The caller must publish the output only after this method succeeds. Both passes
        /// read exactly the original byte length and compare hashes before returning.
        /// </summary>
        public static async Task AnonymizeAsync(Stream input, Stream output,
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
                var value = GetExportToken(text, match.Index, match.Length);
                if (TryGetExportHost(value, out var address) && !address.IsWildcard)
                    aliases.Remember(value.Slice(address.HostStart, address.HostLength));
            }
        }

        private static void AppendAnonymizedChunk(ReadOnlySpan<char> text, ExportHostAliases aliases, StringBuilder output)
        {
            int position = 0;
            var pattern = aliases.HasDnsNames ? ExportAddressOrKnownDns : ExportNetworkAddress;
            foreach (var match in pattern.EnumerateMatches(text))
            {
                var value = GetExportToken(text, match.Index, match.Length);
                int keyStart = value.IndexOf('{');
                if (value.StartsWith("key", StringComparison.OrdinalIgnoreCase) && keyStart > 0)
                {
                    output.Append(text[position..match.Index]);
                    output.Append(value[..keyStart]);
                    output.Append("[key-id omitted]");
                }
                else if (value.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
                {
                    output.Append(text[position..match.Index]);
                    output.Append("magnet:?[redacted]");
                }
                else if (value[0] is '?' or '&')
                {
                    output.Append(text[position..match.Index]);
                    output.Append(value[..(value.IndexOf('=') + 1)]);
                    output.Append("[redacted]");
                }
                else if (TryGetExportHost(value, out var address))
                {
                    output.Append(text[position..match.Index]);
                    output.Append(value[..address.PrefixLength]);
                    var host = value.Slice(address.HostStart, address.HostLength);
                    if (address.IsWildcard) output.Append(host);
                    else output.Append(aliases.GetKnown(host));
                    AppendExportSuffix(value[address.SuffixStart..], address.IsUrl, output);
                }
                else if (aliases.TryGetKnownDns(value, out var alias))
                {
                    output.Append(text[position..match.Index]);
                    output.Append(alias);
                }
                else continue;

                position = match.Index + value.Length;
            }
            output.Append(text[position..]);
        }

        // Apostrophes and parentheses are valid URI characters. Keep them inside a
        // matched token, except for an identifiable closing delimiter around the URL.
        private static ReadOnlySpan<char> GetExportToken(ReadOnlySpan<char> text, int index, int length)
        {
            var value = text.Slice(index, length);
            if (index == 0) return value;

            var opening = text[index - 1];
            if (opening == '\'')
            {
                var trimmed = value.TrimEnd(",;.)".AsSpan());
                if (trimmed.EndsWith("'")) return trimmed[..^1];
            }
            else if (opening == '(')
            {
                var trimmed = value.TrimEnd(",;.".AsSpan());
                if (trimmed.EndsWith(")")) return trimmed[..^1];
            }

            return value;
        }

        private static void AppendExportSuffix(ReadOnlySpan<char> suffix, bool isUrl, StringBuilder output)
        {
            if (!isUrl)
            {
                output.Append(suffix);
                return;
            }

            int pathStart = suffix.IndexOfAny("/\\?#".AsSpan());
            if (pathStart < 0)
            {
                output.Append(suffix);
                return;
            }

            output.Append(suffix[..pathStart]);
            var tail = suffix[pathStart..];
            var trimmed = tail.TrimEnd(",;.)".AsSpan());
            int queryStart = trimmed.IndexOfAny('?', '#');
            var path = queryStart < 0 ? trimmed : trimmed[..queryStart];
            if (!path.IsEmpty)
            {
                var safePaths = SafeExportPaths.GetAlternateLookup<ReadOnlySpan<char>>();
                if (safePaths.Contains(path) ||
                    (path.StartsWith("/<redacted>", StringComparison.Ordinal) && safePaths.Contains(path[11..])))
                    output.Append(path);
                else output.Append("/<redacted>");
            }
            if (queryStart >= 0) output.Append("?[redacted]");
            output.Append(tail[trimmed.Length..]);
        }

        private readonly record struct ExportHostMatch(int HostStart, int HostLength, int PrefixLength, int SuffixStart,
            bool IsUrl = false, bool IsWildcard = false);

        // Regex value matches do not allocate captures. Parse only the matched token's
        // spans, retaining its original scheme, field prefix, explicit port and punctuation.
        private static bool TryGetExportHost(ReadOnlySpan<char> value, out ExportHostMatch result)
        {
            if (value[0] is '?' or '&' || value.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
            {
                result = default;
                return false;
            }

            int scheme = value.IndexOf("://", StringComparison.Ordinal);
            if (scheme >= 0)
            {
                int prefix = scheme + 3;
                int authorityEnd = value[prefix..].IndexOfAny("/\\?#".AsSpan());
                if (authorityEnd < 0) authorityEnd = value.Length - prefix;
                var authority = value.Slice(prefix, authorityEnd).TrimEnd(",;".AsSpan());
                int hostStart = prefix + authority.LastIndexOf('@') + 1;
                var host = value[hostStart..(prefix + authority.Length)];
                int colon = host.LastIndexOf(':');
                int hostLength = host.Length;
                if (colon > 0 && (host.StartsWith("[") ? host.IndexOf(']') + 1 == colon : host.IndexOf(':') == colon)
                    && ushort.TryParse(host[(colon + 1)..], NumberStyles.None, CultureInfo.InvariantCulture, out _))
                    hostLength = colon;

                // Kestrel wildcard bind addresses identify no particular host.
                bool isWildcard = hostStart == prefix && hostLength == 1 && (host[0] == '*' || host[0] == '+');
                result = new(hostStart, hostLength, prefix, hostStart + hostLength, IsUrl: true, IsWildcard: isWildcard);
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
    }
}
