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
namespace Listenarr.Api.Middleware
{
    /// <summary>
    /// Emits request-body metadata when diagnostic logging is enabled.
    /// Contents are always omitted: credentials can occur in any field, including disabled settings.
    /// </summary>
    public class RequestBodyLoggingMiddleware
    {
        private readonly RequestDelegate _next;
        private readonly ILogger<RequestBodyLoggingMiddleware> _logger;
        private readonly bool _enabled;

        public RequestBodyLoggingMiddleware(RequestDelegate next,
            ILogger<RequestBodyLoggingMiddleware> logger, IHostEnvironment hostEnvironment,
            IConfiguration configuration)
        {
            _next = next ?? throw new ArgumentNullException(nameof(next));
            _logger = logger ?? throw new ArgumentNullException(nameof(logger));
            _enabled = hostEnvironment.IsDevelopment()
                || configuration.GetValue<bool>("Listenarr:EnableRequestBodyLogging");
        }

        public async Task InvokeAsync(HttpContext context)
        {
            var method = context.Request.Method;
            if (_enabled && (HttpMethods.IsPost(method) || HttpMethods.IsPut(method) || HttpMethods.IsPatch(method)))
            {
                // Do not buffer or parse the body; downstream sees the original stream even for
                // malformed, truncated, non-JSON, chunked or non-seekable requests.
                _logger.LogInformation("Incoming {Method} request body omitted (ContentLength={ContentLength})",
                    method, context.Request.ContentLength);
            }

            await _next(context);
        }
    }
}
