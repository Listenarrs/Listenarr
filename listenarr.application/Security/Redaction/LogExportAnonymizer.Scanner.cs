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

using System.Globalization;
using System.Net;
using System.Text;

namespace Listenarr.Application.Security.Redaction
{
    public static partial class LogExportAnonymizer
    {

        private sealed partial class ExportScanner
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
                var current = _reader.Available[0];
                var previous = _previousChar;

                if (IsAsciiLetter(current) && IsCredentialAssignmentBoundary(previous) &&
                    await TryProcessCredentialAssignmentAsync(previous, cancellationToken))
                    return true;

                var span = _reader.Available;

                if (current == '\\' && span.Length > 1 && span[1] == '\\')
                    return TryProcessUncHost(span);

                if (current == '/' && span.Length > 1 && span[1] == '/' &&
                    IsProtocolRelativeBoundary(previous) && IsProtocolRelativeAuthorityStart(span))
                {
                    await ProcessUrlAsync(2, cancellationToken);
                    return true;
                }

                if (IsAsciiLetter(current) && IsUrlSchemeBoundary(previous) &&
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
                    await ConsumeBareQueryValueAsync(closer, previous, cancellationToken);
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

                if (current is '"' or '\'')
                    return await TryProcessQuotedCredentialAssignmentAsync(cancellationToken);

                if (current == '<')
                    return await TryProcessStandaloneAngleAsync(cancellationToken);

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
                while (length < limit && IsHostRunChar(span[length]))
                {
                    if (length > 0 && IsAsciiLetter(span[length]) &&
                        TryMatchUrlScheme(span[length..], out _))
                        break;
                    length++;
                }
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
        }
    }
}
