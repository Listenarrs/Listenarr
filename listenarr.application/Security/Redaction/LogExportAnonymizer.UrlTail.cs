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

using System.Text;

namespace Listenarr.Application.Security.Redaction
{
    public static partial class LogExportAnonymizer
    {
        private sealed partial class ExportScanner
        {
            private const string RedactedPlaceholder = "<redacted>";
            private const int RedactedPlaceholderLength = 10;
            private const int MaxAngleLineBreaks = 8;

            private static void AppendTrailingCandidate(StringBuilder pendingTrail, char c)
            {
                if (pendingTrail.Length >= 64) pendingTrail.Remove(0, 32);
                pendingTrail.Append(c);
            }

            private static void FlushPendingTrail(StringBuilder pendingTrail, ref bool inQuery,
                StringBuilder path, ref bool pathOverflow)
            {
                if (pendingTrail.Length == 0) return;
                for (var index = 0; index < pendingTrail.Length; index++)
                    FeedSuffixChar(pendingTrail[index], ref inQuery, path, ref pathOverflow);
                pendingTrail.Clear();
            }

            private async ValueTask<bool> TryProcessStandaloneAngleAsync(CancellationToken cancellationToken)
            {
                var span = _reader.Available;
                if (span.Length < 2) return false;
                var next = span[1];
                if (IsAsciiLetter(next) && TryMatchUrlScheme(span[1..], out _)) return false;
                if (next == '/' && span.Length > 2 && span[2] == '/' &&
                    IsProtocolRelativeAuthorityStart(span[1..]))
                    return false;
                if (next is '<' or '>') return false;
                if (next is ' ' or '\t')
                {
                    var lineEnd = 1;
                    while (lineEnd < span.Length && span[lineEnd] is not ('\r' or '\n')) lineEnd++;
                    if (span[..lineEnd].IndexOf('>') < 0) return false;
                }

                var opener = _previousChar;
                var closer = GetClosingDelimiter(opener);
                var pendingTrail = new StringBuilder(8);
                var path = new StringBuilder(0);
                var (inQuery, _) = await ReadUrlSuffixAsync(closer, pendingTrail, path, false, true,
                    true, opener, cancellationToken);
                Append("<redacted>");
                if (inQuery) Append("?[redacted]");
                Append(pendingTrail.ToString());
                return true;
            }

            private static bool DoubleQuoteEndsUrl(char opener, ReadOnlySpan<char> span)
            {
                if (opener != '"') return false;
                if (span.Length <= 1) return true;
                var next = span[1];
                if (char.IsWhiteSpace(next)) return true;
                if (next is '<' or '>' or '"' or '\'' or ')' or ']' or '}' or '`') return true;
                if (next is '.' or ',' or ';' or ':' or '!' or '?')
                {
                    if (span.Length <= 2) return true;
                    var after = span[2];
                    return char.IsWhiteSpace(after) || after is ')' or ']' or '}' or '>' or '"' or '\'' or '`';
                }
                return false;
            }

            private static bool HasBracketTerminatorAfterLineBreak(ReadOnlySpan<char> span)
            {
                var index = 0;
                if (index < span.Length && span[index] == '\r') index++;
                if (index < span.Length && span[index] == '\n') index++;
                var limit = Math.Min(span.Length, index + ScanLookahead);
                for (; index < limit; index++)
                {
                    var c = span[index];
                    if (c == '[') return false;
                    if (c == ']') return true;
                }
                return false;
            }

            private async ValueTask<(bool InQuery, bool PathOverflow)> ReadUrlSuffixAsync(char closer,
                StringBuilder pendingTrail, StringBuilder path, bool inQuery, bool pathOverflow,
                bool startOpaqueTail, char opener, CancellationToken cancellationToken)
            {
                var opaqueTail = startOpaqueTail;
                var inAngle = opaqueTail && !_reader.Available.IsEmpty && _reader.Available[0] == '<';
                var angleLineBreaks = 0;
                var angleLastWasCr = false;
                var carriedTrail = string.Empty;
                if (opaqueTail && pendingTrail.Length > 0)
                {
                    carriedTrail = pendingTrail.ToString();
                    pendingTrail.Clear();
                }

                while (true)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    await _reader.EnsureAsync(160, cancellationToken);
                    var span = _reader.Available;
                    if (span.IsEmpty) break;

                    var index = 0;
                    if (opaqueTail)
                    {
                        for (; index < span.Length; index++)
                        {
                            var c = span[index];
                            if (inAngle)
                            {
                                if (c == '>')
                                {
                                    inAngle = false;
                                    angleLineBreaks = 0;
                                    angleLastWasCr = false;
                                    pendingTrail.Clear();
                                    continue;
                                }
                                if (c is '\r' or '\n')
                                {
                                    var sameBreak = c == '\n' && angleLastWasCr;
                                    if (!sameBreak)
                                    {
                                        if (angleLineBreaks >= MaxAngleLineBreaks) break;
                                        angleLineBreaks++;
                                    }
                                    angleLastWasCr = c == '\r';
                                    pendingTrail.Clear();
                                    continue;
                                }
                                angleLastWasCr = false;
                                pendingTrail.Clear();
                                continue;
                            }
                            if (char.IsWhiteSpace(c)) break;
                            if (c == '"')
                            {
                                if (DoubleQuoteEndsUrl(opener, span[index..])) break;
                                pendingTrail.Clear();
                                continue;
                            }
                            if (c == '<')
                            {
                                inAngle = true;
                                angleLineBreaks = 0;
                                angleLastWasCr = false;
                                pendingTrail.Clear();
                                continue;
                            }
                            if (IsTrailingCandidate(c, closer))
                            {
                                AppendTrailingCandidate(pendingTrail, c);
                                continue;
                            }
                            pendingTrail.Clear();
                            if (!inQuery && c is '?' or '#') inQuery = true;
                        }
                    }
                    else
                    {
                        for (; index < span.Length; index++)
                        {
                            var c = span[index];
                            if (IsHardUrlEnd(c)) break;
                            if (IsTrailingCandidate(c, closer))
                            {
                                AppendTrailingCandidate(pendingTrail, c);
                                continue;
                            }
                            FlushPendingTrail(pendingTrail, ref inQuery, path, ref pathOverflow);
                            FeedSuffixChar(c, ref inQuery, path, ref pathOverflow);
                        }
                    }

                    var stopped = index < span.Length;
                    Consume(index);
                    if (opaqueTail)
                    {
                        if (stopped) break;
                        continue;
                    }
                    if (!stopped) continue;

                    var stop = _reader.Available[0];
                    if (stop == '"' && !DoubleQuoteEndsUrl(opener, _reader.Available))
                    {
                        opaqueTail = true;
                        inAngle = false;
                        angleLineBreaks = 0;
                        angleLastWasCr = false;
                        if (!inQuery)
                        {
                            path.Clear();
                            pathOverflow = true;
                        }
                        if (pendingTrail.Length > 0)
                        {
                            carriedTrail = pendingTrail.ToString();
                            pendingTrail.Clear();
                        }
                        Consume(1);
                        continue;
                    }
                    if (stop == '<' || (stop == '>' && closer != '>'))
                    {
                        if (stop == '<')
                        {
                            await _reader.EnsureAsync(RedactedPlaceholderLength, cancellationToken);
                            var available = _reader.Available;
                            if (available.Length >= RedactedPlaceholderLength &&
                                available[..RedactedPlaceholderLength].Equals(RedactedPlaceholder,
                                    StringComparison.OrdinalIgnoreCase))
                            {
                                FlushPendingTrail(pendingTrail, ref inQuery, path, ref pathOverflow);
                                for (var pending = 0; pending < RedactedPlaceholder.Length; pending++)
                                    FeedSuffixChar(RedactedPlaceholder[pending], ref inQuery, path,
                                        ref pathOverflow);
                                Consume(RedactedPlaceholderLength);
                                continue;
                            }
                        }

                        opaqueTail = true;
                        inAngle = stop == '<';
                        angleLineBreaks = 0;
                        angleLastWasCr = false;
                        if (!inQuery)
                        {
                            path.Clear();
                            pathOverflow = true;
                        }
                        if (pendingTrail.Length > 0)
                        {
                            carriedTrail = pendingTrail.ToString();
                            pendingTrail.Clear();
                        }
                        Consume(1);
                        continue;
                    }
                    break;
                }

                if (carriedTrail.Length > 0) pendingTrail.Insert(0, carriedTrail);
                return (inQuery, pathOverflow);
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
