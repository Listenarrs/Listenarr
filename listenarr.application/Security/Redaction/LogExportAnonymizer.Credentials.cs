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

                Append("[redacted]");
                var closer = GetClosingDelimiter(previous);
                await ConsumeBareQueryValueAsync(closer, previous, cancellationToken);
                return true;
            }

            private async ValueTask<bool> TryProcessQuotedCredentialAssignmentAsync(
                CancellationToken cancellationToken)
            {
                var span = _reader.Available;
                if (span.Length < 4 || span[0] != '"') return false;
                var limit = Math.Min(span.Length, MaxQueryNameChars + 3);
                var position = 1;
                while (position < limit && IsAssignmentKeyChar(span[position])) position++;
                if (position == 1 || position >= span.Length || span[position] != '"') return false;
                if (!TryNormalizeCredentialQueryName(span[1..position], out _)) return false;
                position++;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                if (position >= span.Length || span[position] != ':') return false;
                position++;
                while (position < span.Length && IsHorizontalSpace(span[position])) position++;
                if (position >= span.Length) return false;
                var first = span[position];
                if (first is '"' or '\'')
                {
                    Append(span[..(position + 1)]);
                    Consume(position + 1);
                    Append("[redacted]");
                    await ConsumeQuotedStringBodyAsync(first, cancellationToken);
                    return true;
                }
                if (first is '{' or '[')
                {
                    Append(span[..position]);
                    Consume(position);
                    Append("[redacted]");
                    await ConsumeJsonContainerAsync(cancellationToken);
                    return true;
                }
                if (first is '}' or ']' or ',' or '\r' or '\n') return false;

                Append(span[..position]);
                Consume(position);
                Append("[redacted]");
                await ConsumeScalarValueAsync(cancellationToken);
                return true;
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
