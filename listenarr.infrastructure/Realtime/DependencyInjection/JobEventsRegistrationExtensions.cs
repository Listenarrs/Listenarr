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
using Listenarr.Infrastructure.Realtime.JobEvents;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Listenarr.Infrastructure.Realtime.DependencyInjection
{
    public static class JobEventsRegistrationExtensions
    {
        // The queue the producers enqueue into (the ids and the replay buffers live in it) and the way its
        // events reach the browsers. Idempotent: every host that makes jobs calls it
        public static IServiceCollection AddJobEvents(this IServiceCollection services)
        {
            services.TryAddSingleton<JobEventQueue>();
            services.TryAddSingleton<IJobEventQueue>(provider => provider.GetRequiredService<JobEventQueue>());
            services.TryAddSingleton<IJobEventSender, SignalRJobEventSender>();
            // Every job type registers a handler, and the API's controller reaches them through one dispatcher
            // (scoped: the handlers use the scoped repositories)
            if (!services.Any(descriptor => descriptor.ServiceType == typeof(UnmatchedScanJobEventHandler)))
            {
                services.AddScoped<UnmatchedScanJobEventHandler>();
                services.AddScoped<IJobEventHandler>(provider => provider.GetRequiredService<UnmatchedScanJobEventHandler>());
            }
            services.TryAddScoped<IJobEventDispatcher, JobEventDispatcher>();
            // The handlers are checked once when the host starts, not on every request
            services.TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, JobEventHandlerValidationService>());
            return services;
        }

        // The one consumer that sends the queue's events. Only where the workers run: a host with the
        // background services off queues events nobody sends
        public static IServiceCollection AddJobEventSending(this IServiceCollection services)
        {
            services.AddJobEvents();
            services.TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, JobEventSendingService>());
            return services;
        }
    }
}
