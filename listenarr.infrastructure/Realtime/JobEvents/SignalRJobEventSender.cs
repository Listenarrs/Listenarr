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
using Listenarr.Application.Realtime.JobEvents;

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // Sends each job event to every browser under its own event name, as a flat message: the event's
    // payload, and its job type, job external id, event id and triggeredBy
    public sealed class SignalRJobEventSender(IHubContext<SettingsHub> hubContext) : IJobEventSender
    {
        public Task SendAsync(JobEvent jobEvent, CancellationToken cancellationToken) =>
            hubContext.Clients.All.SendAsync(jobEvent.EventName, jobEvent.ToWireMessage(), cancellationToken);
    }
}
