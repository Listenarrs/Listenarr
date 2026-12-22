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
    public class AuthenticationEnforcerMiddleware
    {
        private readonly RequestDelegate _next;
        private readonly IStartupConfigService _startupConfigService;
        private readonly ILogger<AuthenticationEnforcerMiddleware> _logger;

        public AuthenticationEnforcerMiddleware(
            RequestDelegate next,
            IStartupConfigService startupConfigService,
            ILogger<AuthenticationEnforcerMiddleware> logger)
        {
            _next = next;
            _startupConfigService = startupConfigService;
            _logger = logger;
        }

        public async Task InvokeAsync(HttpContext context)
        {
            var path = context.Request.Path.Value ?? string.Empty;
            var normalizedApiPath = NormalizeApiVersionedPath(path);
            _logger?.LogDebug("AuthenticationEnforcer: incoming request {Method} {Route}", RequestLogDiagnostics.Method(context), RequestLogDiagnostics.Route(context));

            var authRequired = _startupConfigService.IsAuthenticationRequired();

            if (normalizedApiPath.StartsWith("/api/account/logout", StringComparison.OrdinalIgnoreCase))
            {
                _logger?.LogInformation("Logout request detected: Authenticated={Authenticated}",
                    context.User?.Identity?.IsAuthenticated == true);
            }

            // If endpoint explicitly allows anonymous, skip enforcement
            var endpoint = context.GetEndpoint();
            if (endpoint?.Metadata?.GetMetadata<Microsoft.AspNetCore.Authorization.AllowAnonymousAttribute>() != null)
            {
                await _next(context);
                return;
            }

            // Allow some public paths used by SPA and startup (swagger/ui, antiforgery token, and account login)
            if (path.StartsWith("/swagger", StringComparison.OrdinalIgnoreCase)
                || normalizedApiPath.StartsWith("/api/antiforgery", StringComparison.OrdinalIgnoreCase)
                || normalizedApiPath.StartsWith("/api/account/login", StringComparison.OrdinalIgnoreCase))
            {
                await _next(context);
                return;
            }

            // Serve SPA assets and client-side routes anonymously: if the request is not for an API or realtime hub,
            // let the static file middleware or SPA fallback handle it. This avoids returning 401 for '/'.
            // Keep API and hub routes protected.
            if (!path.StartsWith("/api", StringComparison.OrdinalIgnoreCase) && !path.StartsWith("/hubs", StringComparison.OrdinalIgnoreCase))
            {
                await _next(context);
                return;
            }

            if (authRequired && !(context.User?.Identity?.IsAuthenticated ?? false))
            {
                context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                await context.Response.WriteAsJsonAsync(new { message = "Authentication required" });
                return;
            }

            if (authRequired && context.Request.Path.StartsWithSegments("/hubs/logs", StringComparison.OrdinalIgnoreCase)
                && !HttpSecurityRequestUtils.IsAuthenticatedAdminOrApiKey(context))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            await _next(context);
        }

        private static string NormalizeApiVersionedPath(string path)
        {
            // Convert /api/v1/... (or /api/v1.0/...) -> /api/... for legacy path checks.
            if (!path.StartsWith("/api/v", StringComparison.OrdinalIgnoreCase))
            {
                return path;
            }

            var versionStart = "/api/v".Length;
            var slashAfterVersion = path.IndexOf('/', versionStart);
            if (slashAfterVersion <= 0)
            {
                return path;
            }

            return "/api" + path[slashAfterVersion..];
        }
    }
}
