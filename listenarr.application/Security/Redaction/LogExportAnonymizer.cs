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

namespace Listenarr.Application.Security.Redaction
{
    public static partial class LogExportAnonymizer
    {
        private static readonly string[] ExportHostFieldNames =
        [
            "RemoteIpAddress", "ClientIpAddress", "RemoteAddress", "ClientHost", "RemoteHost",
            "Hostname", "IpAddress", "ServerName", "ClientIp", "RemoteIp", "Host", "Server", "Ip"
        ];

        private static readonly HashSet<string> NonHostEndpointLabels = new(StringComparer.OrdinalIgnoreCase)
        {
            "Status", "StatusCode", "HttpStatus", "Duration", "DurationMs", "Count", "Id", "Line",
            "Position", "Port", "Version"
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

        // Names are stored after lower-casing and removing '%' encoding, '_' and '-'.
        private static readonly HashSet<string> CredentialQueryNames = new(StringComparer.Ordinal)
        {
            "apikey", "xapikey", "accesstoken", "refreshtoken", "idtoken", "authtoken", "token",
            "apitoken", "oauthtoken", "secrettoken", "xapitoken", "bearertoken", "jwttoken",
            "passkey", "password", "passwd", "pwd", "pass", "passphrase", "passcode", "mapassword",
            "httppassword", "torrentpass", "trackerpasskey", "authkey", "privatekey",
            "secret", "clientsecret", "secretkey", "secretaccesskey", "accesskey", "accesskeyid",
            "auth", "authorization", "proxyauthorization", "cookie", "setcookie", "bearer", "jwt",
            "key", "mamid", "sig", "signature", "session", "sessionkey", "sessionid", "sessiontoken",
            "credential", "credentials"
        };

        private static readonly string[] VersionFieldNames =
        [
            "assemblyversion", "fileversion", "webapiversion", "version"
        ];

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
            byte[] originalHash;
            using (var discoverReader = new ExportCharReader(input, length))
            {
                var discoverScanner = new ExportScanner(discoverReader, aliases, discoverOnly: true, writer: null);
                await discoverScanner.ScanAsync(cancellationToken);
                originalHash = discoverReader.FinishHash();
            }

            input.Position = start;
            byte[] verificationHash;
            await using var writer = new StreamWriter(output, new UTF8Encoding(false), 64 * 1024, leaveOpen: true);
            using (var exportReader = new ExportCharReader(input, length))
            {
                var exportScanner = new ExportScanner(exportReader, aliases, discoverOnly: false, writer);
                await exportScanner.ScanAsync(cancellationToken);
                await writer.FlushAsync(cancellationToken);
                verificationHash = exportReader.FinishHash();
            }

            if (!originalHash.AsSpan().SequenceEqual(verificationHash))
                throw new IOException("The log changed while preparing the export.");
        }

        private sealed class ExportCharReader : IDisposable
        {
            private const int ByteBufferSize = 64 * 1024;
            private readonly Stream _input;
            private readonly byte[] _bytes;
            private readonly char[] _chars;
            private readonly Decoder _decoder = Encoding.UTF8.GetDecoder();
            private readonly IncrementalHash _hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            private long _remaining;
            private int _start;
            private int _end;

            public ExportCharReader(Stream input, long length)
            {
                _input = input;
                _remaining = length;
                _bytes = ArrayPool<byte>.Shared.Rent(ByteBufferSize);
                var maxChars = Encoding.UTF8.GetMaxCharCount(ByteBufferSize);
                _chars = ArrayPool<char>.Shared.Rent(maxChars + ExportScanner.ScanLookahead + 32);
            }

            public bool HasMoreInput => _remaining > 0;
            public ReadOnlySpan<char> Available => _chars.AsSpan(_start, _end - _start);

            public void Consume(int count)
            {
                if (count <= 0) return;
                _start += count;
            }

            public async ValueTask EnsureAsync(int minCount, CancellationToken cancellationToken)
            {
                while (_end - _start < minCount && _remaining > 0)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (_start > 0)
                    {
                        var left = _end - _start;
                        if (left > 0) Array.Copy(_chars, _start, _chars, 0, left);
                        _end = left;
                        _start = 0;
                    }

                    var toRead = (int)Math.Min(ByteBufferSize, _remaining);
                    var count = await _input.ReadAsync(_bytes.AsMemory(0, toRead), cancellationToken);
                    if (count == 0)
                        throw new EndOfStreamException("The log was truncated while preparing the export.");
                    _remaining -= count;
                    _hash.AppendData(_bytes.AsSpan(0, count));
                    _end += _decoder.GetChars(_bytes.AsSpan(0, count),
                        _chars.AsSpan(_end, _chars.Length - _end), flush: _remaining == 0);
                }
            }

            public byte[] FinishHash()
            {
                if (_remaining != 0)
                    throw new EndOfStreamException("The log was truncated while preparing the export.");
                return _hash.GetHashAndReset();
            }

            public void Dispose()
            {
                _hash.Dispose();
                ArrayPool<byte>.Shared.Return(_bytes, clearArray: true);
                ArrayPool<char>.Shared.Return(_chars, clearArray: true);
            }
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
                if (host.IsEmpty || _raw.GetAlternateLookup<ReadOnlySpan<char>>().ContainsKey(host)) return;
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

            private static bool HasLetter(ReadOnlySpan<char> value)
            {
                foreach (var c in value)
                    if (char.IsLetter(c)) return true;
                return false;
            }
        }

        private static string NormalizeExportHost(string host, out bool isDns)
        {
            var bracketed = host.StartsWith('[');
            host = host.Trim().Trim('[', ']', '<', '>', '"', '\'', '`', '(', ')', '{', '}').Trim()
                .TrimEnd('.');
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
