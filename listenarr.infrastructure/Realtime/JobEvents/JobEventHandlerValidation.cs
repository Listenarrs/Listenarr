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
using Microsoft.Extensions.DependencyInjection;

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // What the job event handlers must be, checked once when the host starts: one handler per job type, and every
    // command and query request type one the payload binder can serve. A registration that fails these would
    // otherwise fail on every request that reaches it
    internal static class JobEventHandlerValidation
    {
        public static void Validate(IEnumerable<IJobEventHandler> handlers)
        {
            var registered = handlers.ToList();
            var twice = registered.GroupBy(handler => handler.JobType).FirstOrDefault(group => group.Count() > 1);
            if (twice != null)
                throw new InvalidOperationException($"Two job event handlers are registered for the job type {twice.Key}.");
            foreach (var handler in registered)
            {
                foreach (var command in handler.Commands) JobPayloadBinder.EnsureBindable(command.RequestType);
                foreach (var query in handler.Queries) JobPayloadBinder.EnsureBindable(query.RequestType);
            }
        }
    }

    // Runs the check at the host start. The handlers are scoped (they use the scoped repositories), so they are
    // resolved in a scope of their own
    internal sealed class JobEventHandlerValidationService(IServiceScopeFactory scopeFactory) : IHostedService
    {
        public Task StartAsync(CancellationToken cancellationToken)
        {
            using var scope = scopeFactory.CreateScope();
            JobEventHandlerValidation.Validate(scope.ServiceProvider.GetServices<IJobEventHandler>());
            return Task.CompletedTask;
        }

        public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;
    }
}
