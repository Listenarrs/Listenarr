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
using System.Text;

namespace Listenarr.Application.Security.Redaction
{
    public static partial class LogExportAnonymizer
    {

        private sealed partial class ExportScanner
        {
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
                        var atEnd = index < span.Length;
                        var possiblePlaceholder = atEnd && span[index] == '<';
                        Consume(index);
                        if (!atEnd) continue;
                        if (!possiblePlaceholder) break;

                        // A diagnostic placeholder is part of the URL, even across reads.
                        // Other angle brackets still delimit surrounding log text.
                        const string placeholder = "<redacted>";
                        await _reader.EnsureAsync(placeholder.Length, cancellationToken);
                        if (!_reader.Available.StartsWith(placeholder, StringComparison.Ordinal)) break;
                        for (var pending = 0; pending < pendingTrail.Length; pending++)
                            FeedSuffixChar(pendingTrail[pending], ref inQuery, path, ref pathOverflow);
                        pendingTrail.Clear();
                        foreach (var ch in placeholder)
                            FeedSuffixChar(ch, ref inQuery, path, ref pathOverflow);
                        Consume(placeholder.Length);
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
        }
    }
}
