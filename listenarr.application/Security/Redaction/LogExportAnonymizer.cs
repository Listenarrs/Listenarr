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
    public static class LogExportAnonymizer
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
            "passkey", "password", "passwd", "pwd", "pass", "secret", "clientsecret", "secretkey",
            "accesskey", "auth", "authorization", "key", "mamid", "sig", "signature", "session",
            "sessionid", "sessiontoken", "credential", "credentials"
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

        private sealed class ExportScanner
        {
            internal const int ScanLookahead = 2048;
            private const int MaxHostChars = 1024;
            private const int MaxAuthorityChars = 2048;
            private const int MaxQueryNameChars = 256;
            private const int MaxSafePathChars = 96;
            private const int OutputFlushThreshold = 32 * 1024;

            private readonly ExportCharReader _reader;
            private readonly ExportHostAliases _aliases;
            private readonly bool _discoverOnly;
            private readonly StreamWriter? _writer;
            private readonly StringBuilder _output = new(OutputFlushThreshold);
            private char _previousChar;

            public ExportScanner(ExportCharReader reader, ExportHostAliases aliases, bool discoverOnly,
                StreamWriter? writer)
            {
                _reader = reader;
                _aliases = aliases;
                _discoverOnly = discoverOnly;
                _writer = writer;
            }

            public async Task ScanAsync(CancellationToken cancellationToken)
            {
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(ScanLookahead, cancellationToken);
                    if (_reader.Available.IsEmpty) break;
                    if (await ProcessCurrentAsync(cancellationToken))
                    {
                        await FlushOutputIfNeededAsync(cancellationToken);
                        continue;
                    }
                    Append(_reader.Available[0]);
                    Consume(1);
                    await FlushOutputIfNeededAsync(cancellationToken);
                }
                await FlushOutputAsync(cancellationToken);
            }

            private async ValueTask<bool> ProcessCurrentAsync(CancellationToken cancellationToken)
            {
                var span = _reader.Available;
                var current = span[0];
                var previous = _previousChar;

                if (current == '\\' && span.Length > 1 && span[1] == '\\')
                    return TryProcessUncHost(span);

                if (current == '/' && span.Length > 1 && span[1] == '/' &&
                    IsProtocolRelativeBoundary(previous) && IsProtocolRelativeAuthorityStart(span))
                {
                    await ProcessUrlAsync(2, cancellationToken);
                    return true;
                }

                if (IsAsciiLetter(current) && !IsWordChar(previous) &&
                    TryMatchUrlScheme(span, out var schemePrefixLength))
                {
                    await ProcessUrlAsync(schemePrefixLength, cancellationToken);
                    return true;
                }

                if (current is '?' or '&' or ';' && TryMatchBareQueryStart(span, out var queryPrefixLength))
                {
                    var closer = GetClosingDelimiter(previous);
                    Append(span[..queryPrefixLength]);
                    Append("[redacted]");
                    Consume(queryPrefixLength);
                    await ConsumeBareQueryValueAsync(closer, cancellationToken);
                    return true;
                }

                if (current == '[' && TryProcessBracketedHost(span))
                    return true;

                if (IsAsciiLetter(current) && !IsWordChar(previous))
                {
                    if (TryProcessResolvePhrase(span)) return true;
                    if (TryProcessHostField(span)) return true;
                    if (TryProcessVersion(span)) return true;
                    if (IsMagnetStart(span))
                    {
                        await ProcessMagnetAsync(previous, cancellationToken);
                        return true;
                    }
                    if (TryProcessKeyId(span)) return true;
                }

                if ((IsAsciiHexDigit(current) || current == ':') && IsIpv6Boundary(previous) &&
                    TryProcessBareIpv6(span))
                    return true;

                if (IsAsciiDigit(current) && !IsWordChar(previous) && previous != '.' &&
                    TryProcessIPv4(span))
                    return true;

                if (IsHostRunStart(current) && IsHostRunBoundary(previous) &&
                    await TryProcessHostRunAsync(previous, cancellationToken))
                    return true;

                return false;
            }

            private void Consume(int count)
            {
                if (count <= 0) return;
                var available = _reader.Available;
                _previousChar = available[count - 1];
                _reader.Consume(count);
            }

            private void Append(ReadOnlySpan<char> value)
            {
                if (!_discoverOnly) _output.Append(value);
            }

            private void Append(char value)
            {
                if (!_discoverOnly) _output.Append(value);
            }

            private async ValueTask FlushOutputIfNeededAsync(CancellationToken cancellationToken)
            {
                if (_discoverOnly || _output.Length < OutputFlushThreshold) return;
                await _writer!.WriteAsync(_output.ToString().AsMemory(), cancellationToken);
                _output.Clear();
            }

            private async ValueTask FlushOutputAsync(CancellationToken cancellationToken)
            {
                if (_discoverOnly || _output.Length == 0) return;
                await _writer!.WriteAsync(_output.ToString().AsMemory(), cancellationToken);
                _output.Clear();
            }

            private void AppendHost(ReadOnlySpan<char> host)
            {
                if (_discoverOnly)
                {
                    if (!host.IsEmpty) _aliases.Remember(host);
                    return;
                }
                if (host.IsEmpty)
                {
                    Append("[redacted]");
                    return;
                }
                Append(_aliases.GetKnown(host));
            }

            private bool TryProcessUncHost(ReadOnlySpan<char> span)
            {
                var index = 2;
                var limit = Math.Min(span.Length, 2 + MaxHostChars + 1);
                while (index < limit && IsHostRunChar(span[index])) index++;
                var hostLength = index - 2;
                if (hostLength <= 0 || hostLength > MaxHostChars || index >= span.Length || span[index] != '\\')
                    return false;

                Append("\\\\");
                AppendHost(span.Slice(2, hostLength));
                Consume(index);
                return true;
            }

            private bool TryProcessBracketedHost(ReadOnlySpan<char> span)
            {
                if (!TryReadBracketedHost(span, out var length)) return false;
                var literal = span.Slice(1, length - 2);
                var scope = literal.IndexOf('%');
                var address = scope < 0 ? literal : literal[..scope];
                if (address.IsEmpty) return false;
                var hasColon = address.IndexOf(':') >= 0;
                var hasFourDottedParts = address.Count('.') == 3;
                if (!(hasColon || hasFourDottedParts) || !IPAddress.TryParse(address, out _)) return false;

                AppendHost(span[..length]);
                Consume(length);
                return true;
            }

            private bool TryProcessBareIpv6(ReadOnlySpan<char> span)
            {
                if (!TryScanIpv6Literal(span, 0, out var length)) return false;
                AppendHost(span[..length]);
                Consume(length);
                return true;
            }

            private bool TryProcessIPv4(ReadOnlySpan<char> span)
            {
                var position = 0;
                for (var group = 0; group < 4; group++)
                {
                    var start = position;
                    while (position < span.Length && position - start < 3 && IsAsciiDigit(span[position]))
                        position++;
                    if (position == start) return false;
                    if (group < 3)
                    {
                        if (position >= span.Length || span[position] != '.') return false;
                        position++;
                    }
                }

                if (position < span.Length)
                {
                    var next = span[position];
                    if (IsWordChar(next)) return false;
                    if (next == '.' && position + 1 < span.Length && IsWordChar(span[position + 1])) return false;
                }

                if (!IPAddress.TryParse(span[..position], out _)) return false;
                AppendHost(span[..position]);
                Consume(position);
                return true;
            }

            private async ValueTask<bool> TryProcessHostRunAsync(char previous,
                CancellationToken cancellationToken)
            {
                await _reader.EnsureAsync(ScanLookahead, cancellationToken);
                var span = _reader.Available;
                if (span.IsEmpty) return false;
                var limit = Math.Min(span.Length, MaxHostChars + 1);
                var length = 0;
                while (length < limit && IsHostRunChar(span[length])) length++;
                if (length > MaxHostChars)
                {
                    await StreamLongHostRunAsync(cancellationToken);
                    return true;
                }

                var token = span[..length];
                var nextIndex = length;

                if (previous is not ':' and not '/' and not '\\' and not '-' &&
                    nextIndex < span.Length && span[nextIndex] == ':' &&
                    TryReadPortEnd(span, nextIndex, out var portEnd) &&
                    IsHostRunStart(token[0]) && HasLetter(token) &&
                    !NonHostEndpointLabels.GetAlternateLookup<ReadOnlySpan<char>>().Contains(token))
                {
                    AppendHost(token);
                    Append(span[nextIndex..portEnd]);
                    Consume(portEnd);
                    return true;
                }

                if (!_discoverOnly && _aliases.HasDnsNames && _aliases.TryGetKnownDns(token, out var alias))
                {
                    Append(alias!);
                    Consume(length);
                    return true;
                }

                Append(token);
                Consume(length);
                return true;
            }

            private async ValueTask StreamLongHostRunAsync(CancellationToken cancellationToken)
            {
                while (true)
                {
                    var (length, available) = ConsumeHostRunChunk();
                    if (available == 0) return;
                    if (length > 0) await FlushOutputIfNeededAsync(cancellationToken);
                    if (length < available) return;
                    await _reader.EnsureAsync(1, cancellationToken);
                    if (_reader.Available.IsEmpty || !IsHostRunChar(_reader.Available[0])) return;
                }
            }

            private (int Length, int Available) ConsumeHostRunChunk()
            {
                var current = _reader.Available;
                if (current.IsEmpty) return (0, 0);
                var length = 0;
                while (length < current.Length && IsHostRunChar(current[length])) length++;
                if (length > 0)
                {
                    Append(current[..length]);
                    Consume(length);
                }
                return (length, current.Length);
            }

            private bool TryProcessHostField(ReadOnlySpan<char> span)
            {
                if (!TryMatchHostFieldPrefix(span, out var nameLength, out var separatorIndex,
                    out var hostStart))
                    return false;
                if (!TryReadHostLiteral(span, hostStart, out var hostLength)) return false;

                var host = span.Slice(hostStart, hostLength);
                var immediateNumericPort = separatorIndex == nameLength && hostStart == separatorIndex + 1 &&
                    host.Length is >= 1 and <= 5 && IsAsciiDecimal(host) &&
                    ushort.TryParse(host, NumberStyles.None, CultureInfo.InvariantCulture, out _);
                if (immediateNumericPort)
                {
                    AppendHost(span[..nameLength]);
                    Append(span[separatorIndex..(hostStart + hostLength)]);
                    Consume(hostStart + hostLength);
                    return true;
                }

                Append(span[..hostStart]);
                AppendHost(host);
                Consume(hostStart + hostLength);
                return true;
            }

            private bool TryProcessResolvePhrase(ReadOnlySpan<char> span)
            {
                var hostStart = MatchResolvePrefix(span);
                if (hostStart < 0) return false;
                if (!TryReadHostLiteral(span, hostStart, out var hostLength)) return false;

                Append(span[..hostStart]);
                AppendHost(span.Slice(hostStart, hostLength));
                Consume(hostStart + hostLength);
                return true;
            }

            private bool TryProcessVersion(ReadOnlySpan<char> span)
            {
                var nameLength = 0;
                for (var index = 0; index < VersionFieldNames.Length; index++)
                {
                    var name = VersionFieldNames[index];
                    if (!StartsWithIgnoreCase(span, name)) continue;
                    nameLength = name.Length;
                    break;
                }
                if (nameLength == 0) return false;
                if (nameLength < span.Length && !IsHorizontalSpace(span[nameLength]) &&
                    span[nameLength] is not ':' and not '=')
                    return false;

                var position = nameLength;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                var hadWhitespace = position > nameLength;
                if (position < span.Length && span[position] is ':' or '=')
                {
                    position++;
                    while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                }
                else if (!hadWhitespace)
                {
                    return false;
                }

                if (position < span.Length && span[position] is 'v' or 'V') position++;
                if (!TryConsumeDigits(span, ref position)) return false;
                for (var part = 0; part < 3; part++)
                {
                    if (position >= span.Length || span[position] != '.') return false;
                    position++;
                    if (!TryConsumeDigits(span, ref position)) return false;
                }

                if (position < span.Length)
                {
                    var next = span[position];
                    if (IsWordChar(next) || next == '.') return false;
                }

                Append(span[..position]);
                Consume(position);
                return true;
            }

            private bool TryProcessKeyId(ReadOnlySpan<char> span)
            {
                if (!StartsWithIgnoreCase(span, "key")) return false;
                var position = 3;
                if (position >= span.Length || !IsHorizontalSpace(span[position])) return false;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                var afterWhitespace = position;
                if (afterWhitespace + 2 < span.Length &&
                    (span[afterWhitespace] is 'i' or 'I') &&
                    (span[afterWhitespace + 1] is 'd' or 'D') &&
                    position + 2 < span.Length && IsHorizontalSpace(span[afterWhitespace + 2]))
                {
                    position = afterWhitespace + 2;
                    while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                }
                if (position >= span.Length || span[position] != '{') return false;
                var brace = position;
                if (brace + 37 >= span.Length || span[brace + 37] != '}') return false;
                if (!IsUuid(span.Slice(brace + 1, 36))) return false;

                Append(span[..brace]);
                Append("[key-id omitted]");
                Consume(brace + 38);
                return true;
            }

            private static bool TryMatchUrlScheme(ReadOnlySpan<char> span, out int prefixLength)
            {
                prefixLength = 0;
                if (!IsAsciiLetter(span[0])) return false;
                var position = 1;
                var limit = Math.Min(span.Length, 65);
                while (position < limit && IsSchemeChar(span[position])) position++;
                if (position + 2 >= span.Length || position - 0 > 64) return false;
                if (span[position] != ':' || span[position + 1] != '/' || span[position + 2] != '/')
                    return false;
                prefixLength = position + 3;
                return true;
            }

            private static bool IsMagnetStart(ReadOnlySpan<char> span)
            {
                if (!StartsWithIgnoreCase(span, "magnet:?")) return false;
                return span.Length > 8 && !IsHardUrlEnd(span[8]);
            }

            private async ValueTask ProcessMagnetAsync(char opener, CancellationToken cancellationToken)
            {
                var closer = GetClosingDelimiter(opener);
                var pendingTrail = new StringBuilder(16);
                Consume(8);
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(160, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) break;
                    var index = 0;
                    for (; index < span.Length; index++)
                    {
                        var c = span[index];
                        if (IsHardUrlEnd(c)) break;
                        if (IsTrailingCandidate(c, closer))
                        {
                            if (pendingTrail.Length >= 64) pendingTrail.Remove(0, 32);
                            pendingTrail.Append(c);
                        }
                        else
                        {
                            pendingTrail.Clear();
                        }
                    }
                    Consume(index);
                    if (index < span.Length) break;
                }

                Append("magnet:?[redacted]");
                Append(pendingTrail.ToString());
            }

            private static bool TryMatchBareQueryStart(ReadOnlySpan<char> span, out int prefixLength)
            {
                prefixLength = 0;
                if (span.Length < 3) return false;
                var limit = Math.Min(span.Length, 1 + MaxQueryNameChars + 1);
                for (var index = 1; index < limit; index++)
                {
                    var c = span[index];
                    if (c == '=')
                    {
                        if (index == 1) return false;
                        if (!TryNormalizeCredentialQueryName(span.Slice(1, index - 1), out _))
                            return false;
                        prefixLength = index + 1;
                        return true;
                    }
                    if (char.IsWhiteSpace(c) || c is '&' or ';' or '#' or '<' or '>' or '"' or '\'' or
                        '(' or ')' or '[' or ']' or '`' or '{' or '}')
                        return false;
                }
                return false;
            }

            private async ValueTask ConsumeBareQueryValueAsync(char closer, CancellationToken cancellationToken)
            {
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(160, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) return;
                    var index = 0;
                    var stopped = false;
                    while (index < span.Length)
                    {
                        var c = span[index];
                        if (IsHardValueStop(c))
                        {
                            stopped = true;
                            break;
                        }
                        if (c == ';')
                        {
                            if (_reader.HasMoreInput && index + 132 >= span.Length) break;
                            if (LooksLikeQueryParamStart(span, index + 1))
                            {
                                stopped = true;
                                break;
                            }
                            index++;
                            continue;
                        }
                        if (closer != '\0' && c == closer)
                        {
                            if (index + 1 >= span.Length)
                            {
                                if (_reader.HasMoreInput) break;
                                stopped = true;
                                break;
                            }
                            if (IsValueTailBoundary(span[index + 1]))
                            {
                                stopped = true;
                                break;
                            }
                        }
                        index++;
                    }

                    Consume(index);
                    if (stopped) return;
                    if (!_reader.HasMoreInput && _reader.Available.IsEmpty) return;
                }
            }

            private async ValueTask ProcessUrlAsync(int prefixLength, CancellationToken cancellationToken)
            {
                var opener = _previousChar;
                var closer = GetClosingDelimiter(opener);
                var prefix = _reader.Available[..prefixLength].ToString();
                Consume(prefixLength);

                var authority = new StringBuilder(64);
                var pendingTrail = new StringBuilder(8);
                var sawUserInfo = false;
                var overlong = false;
                var bracketHostActive = false;

                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(160, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) break;
                    var c = span[0];
                    if (IsHardUrlEnd(c) || c is '/' or '\\' or '?' or '#' or '{' or '}')
                        break;

                    var bracketClose = closer == ']' && c == ']' && bracketHostActive;
                    if (!bracketClose && IsTrailingCandidate(c, closer))
                    {
                        if (pendingTrail.Length >= 64) pendingTrail.Remove(0, 32);
                        pendingTrail.Append(c);
                        Consume(1);
                        continue;
                    }

                    if (pendingTrail.Length > 0)
                    {
                        AppendAuthorityText(pendingTrail.ToString(), authority, ref overlong,
                            ref bracketHostActive);
                        pendingTrail.Clear();
                    }

                    Consume(1);
                    if (c == '@')
                    {
                        sawUserInfo = true;
                        authority.Clear();
                        overlong = false;
                        bracketHostActive = false;
                        continue;
                    }
                    AppendAuthorityChar(c, authority, ref overlong, ref bracketHostActive);
                }

                var afterAuthority = _reader.Available;
                var hasSuffix = !afterAuthority.IsEmpty && afterAuthority[0] is '/' or '\\' or '?' or '#';
                if (hasSuffix && pendingTrail.Length > 0)
                {
                    AppendAuthorityText(pendingTrail.ToString(), authority, ref overlong, ref bracketHostActive);
                    pendingTrail.Clear();
                }

                var inQuery = false;
                var pathOverflow = false;
                var path = new StringBuilder(64);
                if (hasSuffix)
                {
                    while (true)
                    {
                        cancellationToken.ThrowIfCancellationRequested();
                        await _reader.EnsureAsync(160, cancellationToken);
                        var span = _reader.Available;
                        if (span.IsEmpty) break;
                        var index = 0;
                        for (; index < span.Length; index++)
                        {
                            var c = span[index];
                            if (IsHardUrlEnd(c)) break;
                            if (IsTrailingCandidate(c, closer))
                            {
                                if (pendingTrail.Length >= 64) pendingTrail.Remove(0, 32);
                                pendingTrail.Append(c);
                                continue;
                            }
                            if (pendingTrail.Length > 0)
                            {
                                for (var pending = 0; pending < pendingTrail.Length; pending++)
                                    FeedSuffixChar(pendingTrail[pending], ref inQuery, path, ref pathOverflow);
                                pendingTrail.Clear();
                            }
                            FeedSuffixChar(c, ref inQuery, path, ref pathOverflow);
                        }
                        Consume(index);
                        if (index < span.Length) break;
                    }
                }

                Append(prefix);
                if (overlong)
                {
                    Append("[HOST-redacted]");
                }
                else
                {
                    var authorityText = authority.ToString();
                    if (authorityText.Length == 0)
                    {
                        Append("[redacted]");
                    }
                    else
                    {
                        var hostLength = authorityText.Length;
                        var colon = authorityText.LastIndexOf(':');
                        if (colon > 0 &&
                            (authorityText[0] == '['
                                ? authorityText.IndexOf(']') + 1 == colon
                                : authorityText.IndexOf(':') == colon) &&
                            ushort.TryParse(authorityText.AsSpan(colon + 1), NumberStyles.None,
                                CultureInfo.InvariantCulture, out _))
                        {
                            hostLength = colon;
                        }

                        var host = authorityText.AsSpan(0, hostLength);
                        var isWildcard = !sawUserInfo && host.Length == 1 && (host[0] == '*' || host[0] == '+');
                        if (isWildcard) Append(host);
                        else AppendHost(host);
                        Append(authorityText.AsSpan(hostLength));
                    }
                }

                string? safePath = null;
                var hasPath = pathOverflow || path.Length > 0;
                if (hasPath && !pathOverflow)
                {
                    var pathText = path.ToString();
                    var safe = SafeExportPaths.GetAlternateLookup<ReadOnlySpan<char>>();
                    if (safe.Contains(pathText) ||
                        (pathText.StartsWith("/<redacted>", StringComparison.Ordinal) &&
                         safe.Contains(pathText.AsSpan(11))))
                        safePath = pathText;
                }
                if (hasPath) Append(safePath ?? "/<redacted>");
                if (inQuery) Append("?[redacted]");
                Append(pendingTrail.ToString());
            }

            private static void AppendAuthorityText(string text, StringBuilder authority, ref bool overlong,
                ref bool bracketHostActive)
            {
                for (var index = 0; index < text.Length; index++)
                    AppendAuthorityChar(text[index], authority, ref overlong, ref bracketHostActive);
            }

            private static void AppendAuthorityChar(char c, StringBuilder authority, ref bool overlong,
                ref bool bracketHostActive)
            {
                if (overlong) return;
                if (c == '[' && authority.Length == 0) bracketHostActive = true;
                else if (c == ']' && bracketHostActive) bracketHostActive = false;
                if (authority.Length < MaxAuthorityChars)
                {
                    authority.Append(c);
                }
                else
                {
                    overlong = true;
                    bracketHostActive = false;
                    authority.Clear();
                }
            }

            private static void FeedSuffixChar(char c, ref bool inQuery, StringBuilder path,
                ref bool pathOverflow)
            {
                if (inQuery) return;
                if (c is '?' or '#')
                {
                    inQuery = true;
                    return;
                }
                if (pathOverflow) return;
                if (path.Length < MaxSafePathChars) path.Append(c);
                else pathOverflow = true;
            }

            private static bool TryReadPortEnd(ReadOnlySpan<char> span, int colonIndex, out int portEnd)
            {
                portEnd = colonIndex;
                var position = colonIndex + 1;
                var start = position;
                while (position < span.Length && position - start < 5 && IsAsciiDigit(span[position]))
                    position++;
                if (position == start) return false;
                if (position < span.Length)
                {
                    var next = span[position];
                    if (IsWordChar(next) || next == '.' || next == ':') return false;
                }
                portEnd = position;
                return true;
            }

            private static bool TryMatchHostFieldPrefix(ReadOnlySpan<char> span, out int nameLength,
                out int separatorIndex, out int hostStart)
            {
                nameLength = separatorIndex = hostStart = 0;
                for (var index = 0; index < ExportHostFieldNames.Length; index++)
                {
                    var field = ExportHostFieldNames[index];
                    if (!StartsWithIgnoreCase(span, field)) continue;
                    if (field.Length < span.Length && IsWordChar(span[field.Length]) &&
                        !IsHorizontalSpace(span[field.Length]) && span[field.Length] is not ':' and not '=')
                        continue;
                    nameLength = field.Length;
                    break;
                }
                if (nameLength == 0) return false;

                var position = nameLength;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                if (position >= span.Length || span[position] is not (':' or '=')) return false;
                separatorIndex = position;
                position++;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                hostStart = position;
                return hostStart < span.Length;
            }

            private static int MatchResolvePrefix(ReadOnlySpan<char> span)
            {
                var position = 0;
                if (ConsumeWord(span, ref position, "could"))
                {
                    if (!SkipRequiredHorizontalSpace(span, ref position) ||
                        !ConsumeWord(span, ref position, "not")) return -1;
                }
                else if (ConsumeWord(span, ref position, "failed") || ConsumeWord(span, ref position, "unable"))
                {
                    if (!SkipRequiredHorizontalSpace(span, ref position) ||
                        !ConsumeWord(span, ref position, "to")) return -1;
                }
                else
                {
                    return -1;
                }

                if (!SkipRequiredHorizontalSpace(span, ref position) ||
                    !ConsumeWord(span, ref position, "resolve") ||
                    !SkipRequiredHorizontalSpace(span, ref position) ||
                    !ConsumeWord(span, ref position, "host"))
                    return -1;

                var afterHost = position;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                if (position < span.Length && span[position] == ':')
                {
                    position++;
                    if (!SkipRequiredHorizontalSpace(span, ref position)) return -1;
                }
                else if (position == afterHost)
                {
                    return -1;
                }
                return position < span.Length ? position : -1;
            }

            private static bool TryReadHostLiteral(ReadOnlySpan<char> span, int start, out int length)
            {
                length = 0;
                if (start >= span.Length) return false;
                if (span[start] == '[') return TryReadBracketedHost(span[start..], out length);
                if (TryScanIpv6Literal(span, start, out var ipv6Length))
                {
                    length = ipv6Length;
                    return true;
                }

                var position = start;
                while (position < span.Length && IsHostRunChar(span[position])) position++;
                if (position == start) return false;
                length = position - start;
                return length <= MaxHostChars;
            }

            private static bool TryReadBracketedHost(ReadOnlySpan<char> span, out int length)
            {
                length = 0;
                if (span.IsEmpty || span[0] != '[') return false;
                var limit = Math.Min(span.Length, 160);
                var position = 1;
                var hasContent = false;
                while (position < limit && (IsAsciiHexDigit(span[position]) || span[position] is ':' or '.'))
                {
                    position++;
                    hasContent = true;
                }
                if (!hasContent) return false;
                if (position < limit && span[position] == '%')
                {
                    var scopeStart = position++;
                    while (position < limit && IsScopeChar(span[position])) position++;
                    if (position == scopeStart + 1) position = scopeStart;
                }
                if (position >= limit || span[position] != ']') return false;
                length = position + 1;
                return true;
            }

            private static bool TryScanIpv6Literal(ReadOnlySpan<char> span, int start, out int length)
            {
                length = 0;
                if (start >= span.Length) return false;
                var limit = Math.Min(span.Length, start + 96);
                var position = start;
                while (position < limit && (IsAsciiHexDigit(span[position]) ||
                       span[position] is ':' or '.'))
                    position++;
                if (position == start) return false;

                var addressEnd = position;
                while (addressEnd > start && span[addressEnd - 1] == '.') addressEnd--;
                if (addressEnd == start) return false;
                var address = span[start..addressEnd];
                if (address.Count(':') < 2 || !IPAddress.TryParse(address, out _)) return false;

                var end = addressEnd;
                if (end < limit && span[end] == '%')
                {
                    var scopeEnd = end + 1;
                    while (scopeEnd < limit && IsScopeChar(span[scopeEnd])) scopeEnd++;
                    if (scopeEnd > end + 1) end = scopeEnd;
                }

                if (end < span.Length)
                {
                    var next = span[end];
                    if (IsWordChar(next) || next == ':') return false;
                    if (next == '.' && end + 1 < span.Length && IsWordChar(span[end + 1])) return false;
                }
                length = end - start;
                return true;
            }

            private static bool TryNormalizeCredentialQueryName(ReadOnlySpan<char> raw, out string name)
            {
                name = string.Empty;
                if (raw.IsEmpty || raw.Length > MaxQueryNameChars) return false;
                var current = raw.ToString();
                for (var round = 0; round < 8; round++)
                {
                    if (!TryDecodePercentOnce(current, out var next)) return false;
                    if (next == current) break;
                    current = next;
                }

                var normalized = new StringBuilder(current.Length);
                foreach (var c in current.Where(c => c is not ('_' or '-')))
                {
                    if (c is >= 'A' and <= 'Z') normalized.Append((char)(c + 32));
                    else if (c is >= 'a' and <= 'z' or >= '0' and <= '9') normalized.Append(c);
                    else return false;
                }
                name = normalized.ToString();
                return CredentialQueryNames.Contains(name);
            }

            private static bool TryDecodePercentOnce(string input, out string output)
            {
                output = string.Empty;
                if (input.IndexOf('%') < 0)
                {
                    output = input;
                    return true;
                }
                var decoded = new StringBuilder(input.Length);
                for (var index = 0; index < input.Length; index++)
                {
                    var c = input[index];
                    if (c == '%' && index + 2 < input.Length &&
                        TryHexValue(input[index + 1], out var high) &&
                        TryHexValue(input[index + 2], out var low))
                    {
                        var value = (high << 4) | low;
                        if (value > 0x7F) return false;
                        decoded.Append((char)value);
                        index += 2;
                    }
                    else
                    {
                        decoded.Append(c);
                    }
                }
                output = decoded.ToString();
                return true;
            }

            private static bool TryHexValue(char c, out int value)
            {
                if (c is >= '0' and <= '9') { value = c - '0'; return true; }
                if (c is >= 'a' and <= 'f') { value = c - 'a' + 10; return true; }
                if (c is >= 'A' and <= 'F') { value = c - 'A' + 10; return true; }
                value = 0;
                return false;
            }

            private static bool LooksLikeQueryParamStart(ReadOnlySpan<char> span, int start)
            {
                var limit = Math.Min(span.Length, start + 129);
                for (var index = start; index < limit; index++)
                {
                    var c = span[index];
                    if (c == '=') return index > start;
                    if (char.IsWhiteSpace(c) || c is '&' or ';' or '#' or '<' or '>' or '"' or '\'' or
                        '(' or ')' or '[' or ']' or '`' or '{' or '}')
                        return false;
                }
                return false;
            }

            private static bool IsHardValueStop(char c) =>
                char.IsWhiteSpace(c) || c is '&' or '<' or '>' or '"';

            private static bool IsValueTailBoundary(char c) =>
                char.IsWhiteSpace(c) || c is '&' or ';' or '<' or '>' or '"' or '\'' or ')' or ']' or '}' or
                    '`' or ',' or '.' or ':' or '!' or '?';

            private static bool IsHardUrlEnd(char c) =>
                char.IsWhiteSpace(c) || c is '<' or '>' or '"';

            private static bool IsTrailingCandidate(char c, char closer) =>
                c is ',' or ';' or '.' or ')' || (closer != '\0' && c == closer);

            private static char GetClosingDelimiter(char opener) => opener switch
            {
                '\'' => '\'',
                '(' => ')',
                '[' => ']',
                '`' => '`',
                '{' => '}',
                _ => '\0'
            };

            private static bool IsProtocolRelativeBoundary(char previous) =>
                !IsWordChar(previous) && previous is not ':' and not '/' and not '\\';

            private static bool IsProtocolRelativeAuthorityStart(ReadOnlySpan<char> span)
            {
                if (span.Length <= 2) return false;
                var next = span[2];
                return !IsHardUrlEnd(next) && next is not '/' and not '\\' and not '?' and not '#' and
                    not '{' and not '}';
            }

            private static bool IsHostRunStart(char c) => char.IsLetterOrDigit(c) || c == '_';

            private static bool IsHostRunBoundary(char previous) =>
                !IsWordChar(previous) && previous != '.' && previous != '-';

            private static bool IsHostRunChar(char c) =>
                char.IsLetterOrDigit(c) || c is '_' or '.' or '-';

            private static bool IsWordChar(char c) => char.IsLetterOrDigit(c) || c == '_';

            private static bool IsIpv6Boundary(char previous) =>
                !IsWordChar(previous) && previous != '.' && previous != ':';

            private static bool IsAsciiLetter(char c) => c is >= 'A' and <= 'Z' or >= 'a' and <= 'z';
            private static bool IsAsciiDigit(char c) => c is >= '0' and <= '9';

            private static bool IsAsciiHexDigit(char c) =>
                IsAsciiDigit(c) || c is >= 'a' and <= 'f' or >= 'A' and <= 'F';

            private static bool IsSchemeChar(char c) =>
                IsAsciiLetter(c) || IsAsciiDigit(c) || c is '+' or '-' or '.';

            private static bool IsScopeChar(char c) =>
                char.IsLetterOrDigit(c) || c is '_' or '.' or '-';

            private static bool IsHorizontalSpace(char c) => c is ' ' or '\t';

            private static bool IsAsciiDecimal(ReadOnlySpan<char> value)
            {
                foreach (var c in value)
                    if (!IsAsciiDigit(c)) return false;
                return true;
            }

            private static bool HasLetter(ReadOnlySpan<char> value)
            {
                foreach (var c in value)
                    if (char.IsLetter(c)) return true;
                return false;
            }

            private static bool StartsWithIgnoreCase(ReadOnlySpan<char> span, string value) =>
                span.Length >= value.Length && span[..value.Length].Equals(value, StringComparison.OrdinalIgnoreCase);

            private static bool ConsumeWord(ReadOnlySpan<char> span, ref int position, string word)
            {
                if (!StartsWithIgnoreCase(span[position..], word)) return false;
                position += word.Length;
                return true;
            }

            private static bool SkipRequiredHorizontalSpace(ReadOnlySpan<char> span, ref int position)
            {
                var start = position;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                return position > start;
            }

            private static bool TryConsumeDigits(ReadOnlySpan<char> span, ref int position)
            {
                var start = position;
                while (position < span.Length && IsAsciiDigit(span[position])) position++;
                return position > start;
            }

            private static bool IsUuid(ReadOnlySpan<char> value)
            {
                if (value.Length != 36) return false;
                for (var index = 0; index < value.Length; index++)
                {
                    if (index is 8 or 13 or 18 or 23)
                    {
                        if (value[index] != '-') return false;
                    }
                    else if (!IsAsciiHexDigit(value[index]))
                    {
                        return false;
                    }
                }
                return true;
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
