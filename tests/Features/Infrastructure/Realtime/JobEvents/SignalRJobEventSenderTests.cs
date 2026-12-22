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
using Listenarr.Infrastructure.Realtime.JobEvents;
using Microsoft.AspNetCore.SignalR;

namespace Listenarr.Tests.Features.Infrastructure.Realtime.JobEvents;

// An event reaches every browser under its own name, as a flat message the page can read without unwrapping
[Trait("Name", "SignalRJobEventSenderTests")]
[Trait("Category", "Realtime")]
public sealed class SignalRJobEventSenderTests : BaseTests
{
    [Fact]
    public async Task SendAsync_SendsThePayloadWithTheJobTypeIdsAndTriggeredBy_UnderTheEventName()
    {
        var proxy = new Mock<IClientProxy>();
        object?[]? sentArguments = null;
        string? sentMethod = null;
        proxy.Setup(clients => clients.SendCoreAsync(It.IsAny<string>(), It.IsAny<object?[]>(), It.IsAny<CancellationToken>()))
            .Callback<string, object?[], CancellationToken>((method, arguments, _) =>
            {
                sentMethod = method;
                sentArguments = arguments;
            })
            .Returns(Task.CompletedTask);
        var hubClients = new Mock<IHubClients>();
        hubClients.SetupGet(clients => clients.All).Returns(proxy.Object);
        var hubContext = new Mock<IHubContext<SettingsHub>>();
        hubContext.SetupGet(context => context.Clients).Returns(hubClients.Object);
        var jobExternalId = Guid.NewGuid();
        var triggeredBy = new JobEventOrigin("browser-1", "session-1");
        var jobEvent = new JobEvent(
            JobEventTypes.UnmatchedScan,
            "UnmatchedScanJobChanged",
            new JobEventId(1_700_000_000_000, 4),
            jobExternalId,
            triggeredBy,
            new Dictionary<string, object?> { ["status"] = "Queued" });

        await new SignalRJobEventSender(hubContext.Object).SendAsync(jobEvent, CancellationToken.None);

        Assert.Equal("UnmatchedScanJobChanged", sentMethod);
        var message = Assert.IsAssignableFrom<IReadOnlyDictionary<string, object?>>(Assert.Single(sentArguments!));
        var payload = Assert.IsAssignableFrom<IReadOnlyDictionary<string, object?>>(message["payload"]);
        Assert.Equal("Queued", payload["status"]);
        Assert.Equal("UnmatchedScan", message["jobType"]);
        Assert.Equal("1700000000000-4", message["eventId"]);
        Assert.Equal(jobExternalId, message["jobExternalId"]);
        Assert.Equal(triggeredBy, message["triggeredBy"]);
    }

    [Fact]
    public void ToWireMessage_IsTheEnvelope_WithEveryEmptyFieldAsAnExplicitNull_AndTheTypesOwnFieldsInThePayload()
    {
        var jobEvent = new JobEvent(
            JobEventTypes.UnmatchedScan,
            "UnmatchedScanJobChanged",
            new JobEventId(1, 0),
            null,
            null,
            new Dictionary<string, object?> { ["eventId"] = "inside", ["status"] = "Queued" });

        var message = jobEvent.ToWireMessage();

        Assert.Equal(
            ["eventId", "jobExternalId", "jobType", "lastChangeBy", "origin", "payload", "triggeredBy"],
            message.Keys.Order());
        Assert.Equal("1-0", message["eventId"]);
        Assert.Equal(JobEventTypes.UnmatchedScan, message["jobType"]);
        Assert.Null(message["jobExternalId"]);
        Assert.Null(message["triggeredBy"]);
        Assert.Null(message["origin"]);
        Assert.Null(message["lastChangeBy"]);
        // What the payload holds stays in it, whatever its names
        var payload = Assert.IsAssignableFrom<IReadOnlyDictionary<string, object?>>(message["payload"]);
        Assert.Equal("inside", payload["eventId"]);
        Assert.Equal("Queued", payload["status"]);
    }

    [Fact]
    public void ToWireMessage_NamesWhoStartedTheJob_AndWhoTriggeredThisEvent_AsItsLastChange()
    {
        var origin = new JobEventOrigin("browser-1", "session-1");
        var triggeredBy = new JobEventOrigin("browser-2", "session-9");
        var jobExternalId = Guid.NewGuid();
        var jobEvent = new JobEvent(
            JobEventTypes.UnmatchedScan,
            "UnmatchedScanJobChanged",
            new JobEventId(1, 7),
            jobExternalId,
            triggeredBy,
            new Dictionary<string, object?>(),
            origin);

        var message = jobEvent.ToWireMessage();

        Assert.Equal(jobExternalId, message["jobExternalId"]);
        Assert.Equal(origin, message["origin"]);
        Assert.Equal(triggeredBy, message["triggeredBy"]);
        Assert.Equal(triggeredBy, message["lastChangeBy"]);
    }
}
