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

            private async ValueTask<(bool InQuery, bool PathOverflow)> ReadUrlSuffixAsync(char closer,
                StringBuilder pendingTrail, StringBuilder path, bool inQuery, bool pathOverflow,
                bool startOpaqueTail, CancellationToken cancellationToken)
            {
                var opaqueTail = startOpaqueTail;
                var inAngle = opaqueTail && !_reader.Available.IsEmpty && _reader.Available[0] == '<';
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
                                    pendingTrail.Clear();
                                    continue;
                                }
                                if (c == '"' || (char.IsWhiteSpace(c) && c is not (' ' or '\t')))
                                    break;
                                pendingTrail.Clear();
                                continue;
                            }
                            if (char.IsWhiteSpace(c) || c == '"') break;
                            if (c == '<')
                            {
                                inAngle = true;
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
