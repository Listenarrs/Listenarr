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

namespace Listenarr.Application.Realtime.JobEvents
{
    // "<bootTimestamp>-<count>": the order of the events of one job type. A newer boot is newer whatever
    // the counts; within one boot the higher count is newer, and a type's counts are consecutive
    public readonly record struct JobEventId(long BootTimestamp, long Count) : IComparable<JobEventId>
    {
        private const char Separator = '-';

        public override string ToString() =>
            string.Create(CultureInfo.InvariantCulture, $"{BootTimestamp}{Separator}{Count}");

        public int CompareTo(JobEventId other) =>
            BootTimestamp != other.BootTimestamp
                ? BootTimestamp.CompareTo(other.BootTimestamp)
                : Count.CompareTo(other.Count);

        // Digits only on each side of the one dash: no sign, no space, no second dash
        public static bool TryParse(string? text, out JobEventId eventId)
        {
            eventId = default;
            if (text == null) return false;
            var parts = text.Split(Separator);
            if (parts.Length != 2
                || !long.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var bootTimestamp)
                || !long.TryParse(parts[1], NumberStyles.None, CultureInfo.InvariantCulture, out var count))
                return false;
            eventId = new JobEventId(bootTimestamp, count);
            return true;
        }
    }
}
