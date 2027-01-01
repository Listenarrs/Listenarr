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
using Listenarr.Tests.Common;
using Listenarr.Application.Realtime.JobEvents;

namespace Listenarr.Tests.Features.Application.Realtime.JobEvents;

// An event id is "<bootTimestamp>-<count>": a newer boot is newer whatever the counts, and within one boot
// the higher count is newer
[Trait("Name", "JobEventIdTests")]
[Trait("Category", "Application")]
public sealed class JobEventIdTests : BaseTests
{
    private const long BootTimestamp = 1_765_700_000_000;

    [Fact]
    public void ToString_IsTheBootTimestampAndTheCountJoinedByADash()
    {
        Assert.Equal("1765700000000-7", new JobEventId(BootTimestamp, 7).ToString());
    }

    [Fact]
    public void TryParse_AnIdItFormatted_GivesTheSameId()
    {
        var id = new JobEventId(BootTimestamp, 42);

        Assert.True(JobEventId.TryParse(id.ToString(), out var parsed));

        Assert.Equal(id, parsed);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("12")]
    [InlineData("12-")]
    [InlineData("-5")]
    [InlineData("12--5")]
    [InlineData("12-5-6")]
    [InlineData("abc-5")]
    [InlineData("12-abc")]
    [InlineData("12-5 ")]
    [InlineData("99999999999999999999-5")]
    public void TryParse_AMalformedId_IsRefused(string? text)
    {
        Assert.False(JobEventId.TryParse(text, out _));
    }

    [Fact]
    public void CompareTo_ANewerBoot_IsNewerWhateverTheCounts()
    {
        var older = new JobEventId(BootTimestamp, 900);
        var newer = new JobEventId(BootTimestamp + 1, 0);

        Assert.True(newer.CompareTo(older) > 0);
        Assert.True(older.CompareTo(newer) < 0);
    }

    [Fact]
    public void CompareTo_WithinOneBoot_TheHigherCountIsNewer()
    {
        var older = new JobEventId(BootTimestamp, 3);
        var newer = new JobEventId(BootTimestamp, 4);

        Assert.True(newer.CompareTo(older) > 0);
        Assert.Equal(0, older.CompareTo(new JobEventId(BootTimestamp, 3)));
    }
}
