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
    public static partial class LogExportAnonymizer
    {
        private sealed partial class ExportScanner
        {
            private static bool IsAssignmentKeyChar(char c) =>
                char.IsAsciiLetterOrDigit(c) || c is '_' or '-';

            private static bool IsJsonWhitespace(char c) => c is ' ' or '\t' or '\r' or '\n';

            private static bool IsCredentialAssignmentBoundary(char previous) =>
                IsHostRunBoundary(previous) || previous == '-';

            private async ValueTask<bool> TryProcessCredentialAssignmentAsync(char previous,
                CancellationToken cancellationToken)
            {
                var span = _reader.Available;
                var limit = Math.Min(span.Length, MaxQueryNameChars + 2);
                var position = 0;
                while (position < limit && IsAssignmentKeyChar(span[position])) position++;
                if (position == 0) return false;
                var keyLength = position;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                if (position >= span.Length) return false;
                var separator = span[position];
                if (separator is not ('=' or ':')) return false;
                if (!TryNormalizeCredentialQueryName(span[..keyLength], out _)) return false;

                position++;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                Append(span[..position]);
                Consume(position);

                if (separator == ':')
                {
                    await _reader.EnsureAsync(1, cancellationToken);
                    if (!_reader.Available.IsEmpty && _reader.Available[0] == '"')
                    {
                        Append("\"[redacted]");
                        Consume(1);
                        await ConsumeQuotedStringBodyAsync('"', cancellationToken);
                    }
                    else
                    {
                        Append("[redacted]");
                        await ConsumeStructureLineValueAsync(cancellationToken);
                    }
                    return true;
                }

                await _reader.EnsureAsync(1, cancellationToken);
                var valueStart = _reader.Available;
                if (!valueStart.IsEmpty && (valueStart[0] is '"' or '\''))
                {
                    var quote = valueStart[0];
                    Append(quote);
                    Consume(1);
                    Append("[redacted]");
                    await ConsumeQuotedStringBodyAsync(quote, cancellationToken);
                    return true;
                }

                Append("[redacted]");
                var closer = GetClosingDelimiter(previous);
                await ConsumeBareQueryValueAsync(closer, previous, cancellationToken);
                return true;
            }

            private async ValueTask<bool> TryProcessQuotedCredentialAssignmentAsync(
                CancellationToken cancellationToken)
            {
                var span = _reader.Available;
                if (!TryReadQuotedCredentialKey(span, span[0], out var keyEnd)) return false;

                Append(span[..keyEnd]);
                Consume(keyEnd);

                await ConsumeJsonWhitespaceAsync(cancellationToken);
                span = _reader.Available;
                if (span.IsEmpty || span[0] != ':') return true;
                Append(':');
                Consume(1);

                await ConsumeJsonWhitespaceAsync(cancellationToken);
                span = _reader.Available;
                if (span.IsEmpty) return true;
                var first = span[0];
                if (first is '"' or '\'')
                {
                    Append(first);
                    Consume(1);
                    Append("[redacted]");
                    await ConsumeQuotedStringBodyAsync(first, cancellationToken);
                    return true;
                }
                if (first is '{' or '[')
                {
                    Append("[redacted]");
                    await ConsumeJsonContainerAsync(cancellationToken);
                    return true;
                }
                if (first is '}' or ']' or ',') return true;

                Append("[redacted]");
                await ConsumeScalarValueAsync(cancellationToken);
                return true;
            }

            private static bool TryReadQuotedCredentialKey(ReadOnlySpan<char> span, char quote,
                out int keyEnd)
            {
                keyEnd = 0;
                if (span.Length < 3 || span[0] != quote) return false;
                var limit = Math.Min(span.Length, MaxQueryNameChars * 6 + 2);
                Span<char> decoded = stackalloc char[MaxQueryNameChars];
                var decodedLength = 0;
                var position = 1;
                while (position < limit)
                {
                    var c = span[position];
                    if (c == quote)
                    {
                        keyEnd = position + 1;
                        return decodedLength > 0 &&
                            TryNormalizeCredentialQueryName(decoded[..decodedLength], out _);
                    }
                    if (c == '\\')
                    {
                        if (!TryDecodeJsonPropertyEscape(span, ref position, decoded,
                            ref decodedLength))
                            return false;
                        continue;
                    }
                    if (!IsAssignmentKeyChar(c)) return false;
                    if (decodedLength >= MaxQueryNameChars) return false;
                    decoded[decodedLength++] = c;
                    position++;
                }
                return false;
            }

            private static bool TryDecodeJsonPropertyEscape(ReadOnlySpan<char> span, ref int position,
                Span<char> decoded, ref int decodedLength)
            {
                if (position + 1 >= span.Length) return false;
                char value;
                switch (span[position + 1])
                {
                    case '"': value = '"'; position += 2; break;
                    case '\\': value = '\\'; position += 2; break;
                    case '/': value = '/'; position += 2; break;
                    case 'b': value = '\b'; position += 2; break;
                    case 'f': value = '\f'; position += 2; break;
                    case 'n': value = '\n'; position += 2; break;
                    case 'r': value = '\r'; position += 2; break;
                    case 't': value = '\t'; position += 2; break;
                    case 'u':
                        if (position + 5 >= span.Length) return false;
                        var code = 0;
                        for (var index = 0; index < 4; index++)
                        {
                            if (!TryHexValue(span[position + 2 + index], out var digit)) return false;
                            code = (code << 4) | digit;
                        }
                        value = (char)code;
                        position += 6;
                        break;
                    default:
                        return false;
                }
                if (decodedLength >= MaxQueryNameChars) return false;
                decoded[decodedLength++] = value;
                return true;
            }

            private async ValueTask ConsumeJsonWhitespaceAsync(CancellationToken cancellationToken)
            {
                while (true)
                {
                    await _reader.EnsureAsync(1, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) return;
                    var length = 0;
                    while (length < span.Length && IsJsonWhitespace(span[length])) length++;
                    if (length == 0) return;
                    var consumedAll = length == span.Length;
                    Append(span[..length]);
                    Consume(length);
                    await FlushOutputIfNeededAsync(cancellationToken);
                    if (!consumedAll) return;
                }
            }

            private async ValueTask ConsumeJsonContainerAsync(CancellationToken cancellationToken)
            {
                var depth = 0;
                var inString = false;
                var escaped = false;
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(1, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) return;
                    var index = 0;
                    for (; index < span.Length; index++)
                    {
                        var c = span[index];
                        if (inString)
                        {
                            if (escaped) escaped = false;
                            else if (c == '\\') escaped = true;
                            else if (c == '"') inString = false;
                            continue;
                        }
                        if (c == '"')
                        {
                            inString = true;
                            continue;
                        }
                        if (c is '{' or '[')
                        {
                            depth++;
                            continue;
                        }
                        if (c is '}' or ']')
                        {
                            depth--;
                            if (depth <= 0)
                            {
                                Consume(index + 1);
                                return;
                            }
                        }
                    }
                    Consume(index);
                    if (!_reader.HasMoreInput) return;
                }
            }

            private async ValueTask ConsumeScalarValueAsync(CancellationToken cancellationToken)
            {
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(1, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) return;
                    var index = 0;
                    for (; index < span.Length; index++)
                    {
                        var c = span[index];
                        if (char.IsWhiteSpace(c) || c is ',' or '}' or ']') break;
                    }
                    Consume(index);
                    if (index < span.Length || !_reader.HasMoreInput) return;
                }
            }

            private async ValueTask ConsumeStructureLineValueAsync(CancellationToken cancellationToken)
            {
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(1, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) return;
                    var index = 0;
                    for (; index < span.Length; index++)
                    {
                        var c = span[index];
                        if (c is '\r' or '\n' or '}' or ']') break;
                    }
                    Consume(index);
                    if (index < span.Length || !_reader.HasMoreInput) return;
                }
            }

            private async ValueTask ConsumeQuotedStringBodyAsync(char quote,
                CancellationToken cancellationToken)
            {
                var escaped = false;
                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(1, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) return;
                    var index = 0;
                    var closed = false;
                    for (; index < span.Length; index++)
                    {
                        var c = span[index];
                        if (escaped)
                        {
                            escaped = false;
                            continue;
                        }
                        if (c == '\\')
                        {
                            escaped = true;
                            continue;
                        }
                        if (c == quote)
                        {
                            closed = true;
                            break;
                        }
                    }
                    if (closed)
                    {
                        Consume(index + 1);
                        Append(quote);
                        return;
                    }
                    Consume(index);
                    if (!_reader.HasMoreInput) return;
                }
            }
        }
    }
}
