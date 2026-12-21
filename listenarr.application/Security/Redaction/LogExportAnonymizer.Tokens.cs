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

using System.Net;
using System.Text;

namespace Listenarr.Application.Security.Redaction
{
    public static partial class LogExportAnonymizer
    {

        private sealed partial class ExportScanner
        {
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
                var hostConsumed = false;
                if (ConsumeWord(span, ref position, "getaddrinfo"))
                {
                    if (!SkipRequiredHorizontalSpace(span, ref position) ||
                        !ConsumeWord(span, ref position, "failed") ||
                        !SkipRequiredHorizontalSpace(span, ref position) ||
                        !ConsumeWord(span, ref position, "for") ||
                        !SkipRequiredHorizontalSpace(span, ref position) ||
                        !ConsumeWord(span, ref position, "host")) return -1;
                    hostConsumed = true;
                }
                else if (ConsumeWord(span, ref position, "could"))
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

                if (!hostConsumed &&
                    (!SkipRequiredHorizontalSpace(span, ref position) ||
                     !ConsumeWord(span, ref position, "resolve") ||
                     !SkipRequiredHorizontalSpace(span, ref position) ||
                     !ConsumeWord(span, ref position, "host")))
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
                if (span[start] == '[')
                    return TryReadBracketedHost(span[start..], out length) ||
                        TryReadDelimitedHost(span, start, out length);
                if (span[start] == '<') return TryReadAngleHost(span, start, out length);
                if (span[start] is '"' or '\'' or '`' or '(' or '{')
                    return TryReadDelimitedHost(span, start, out length);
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

            private static bool TryReadAngleHost(ReadOnlySpan<char> span, int start, out int length)
            {
                length = 0;
                var limit = Math.Min(span.Length, start + MaxHostChars);
                var position = start + 1;
                var closed = false;
                while (position < limit)
                {
                    var c = span[position];
                    if (c is '\r' or '\n') break;
                    if (!closed)
                    {
                        if (c == '>')
                        {
                            closed = true;
                            position++;
                            continue;
                        }
                        position++;
                        continue;
                    }
                    if (char.IsWhiteSpace(c)) break;
                    position++;
                }
                if (position == start + 1) return false;
                length = position - start;
                return true;
            }

            private static bool TryReadDelimitedHost(ReadOnlySpan<char> span, int start, out int length)
            {
                length = 0;
                var closer = span[start] switch
                {
                    '"' => '"',
                    '\'' => '\'',
                    '`' => '`',
                    '(' => ')',
                    '{' => '}',
                    '[' => ']',
                    _ => '\0'
                };
                if (closer == '\0') return false;
                var limit = Math.Min(span.Length, start + MaxHostChars);
                var position = start + 1;
                while (position < limit)
                {
                    var c = span[position++];
                    if (c is '\r' or '\n')
                    {
                        position--;
                        break;
                    }
                    if (c == closer) break;
                }
                if (position <= start + 1) return false;
                length = position - start;
                return true;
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
                '<' => '>',
                _ => '\0'
            };

            private static bool IsProtocolRelativeBoundary(char previous) =>
                previous is not ':' and not '/' and not '\\';

            private static bool IsUrlSchemeBoundary(char previous) =>
                !IsWordChar(previous) || previous == '_' || previous > 0x7F;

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
    }
}
