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
using Microsoft.AspNetCore.Antiforgery;
using System.Text.RegularExpressions;

namespace Listenarr.Api.Middleware
{
    public class AntiforgeryValidationMiddleware
    {
        private static readonly Regex VersionedIndexerOrSystemPathRegex = new(
            @"^/api/v\d+(?:\.\d+)?/(indexer|system)(?:/|$)",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private readonly RequestDelegate _next;
        private readonly IAntiforgery _antiforgery;
        private readonly Microsoft.Extensions.Logging.ILogger<AntiforgeryValidationMiddleware> _logger;

        public AntiforgeryValidationMiddleware(RequestDelegate next, IAntiforgery antiforgery, Microsoft.Extensions.Logging.ILogger<AntiforgeryValidationMiddleware> logger)
        {
            _next = next;
            _antiforgery = antiforgery;
            _logger = logger;
        }

        public async Task InvokeAsync(HttpContext context)
        {
            var method = RequestLogDiagnostics.Method(context);
            var path = context.Request.Path.Value ?? string.Empty;
            var normalizedApiPath = NormalizeApiVersionedPath(path);
            _logger?.LogDebug("AntiforgeryMiddleware: incoming request {Method} {Route}", method, RequestLogDiagnostics.Route(context));

            // Only validate for unsafe HTTP methods
            if (HttpMethods.IsPost(context.Request.Method)
                || HttpMethods.IsPut(context.Request.Method)
                || HttpMethods.IsDelete(context.Request.Method)
                || HttpMethods.IsPatch(context.Request.Method))
            {
                _logger?.LogDebug("AntiforgeryMiddleware: request method is considered unsafe; checking endpoint metadata and path whitelist");
                var endpoint = context.GetEndpoint();
                // Skip if endpoint allows anonymous access
                if (endpoint?.Metadata?.GetMetadata<Microsoft.AspNetCore.Authorization.AllowAnonymousAttribute>() != null)
                {
                    _logger?.LogDebug("AntiforgeryMiddleware: endpoint allows anonymous, skipping antiforgery validation");
                    await _next(context);
                    return;
                }

                // Skip if endpoint explicitly opts out of antiforgery via IgnoreAntiforgeryToken
                // Accept either the MVC attribute or the antiforgery attribute type if present.
                if (endpoint?.Metadata?.GetMetadata<Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute>() != null)
                {
                    _logger?.LogDebug("AntiforgeryMiddleware: endpoint requests antiforgery be ignored, skipping antiforgery validation");
                    await _next(context);
                    return;
                }

                // Skip antiforgery for requests authenticated via API key — these are programmatic
                // (machine-to-machine) requests that cannot carry a browser cookie/token pair.
                if (context.User?.Identity?.IsAuthenticated == true
                    && context.User.FindFirst("AuthMethod")?.Value == "ApiKey")
                {
                    _logger?.LogDebug("AntiforgeryMiddleware: request authenticated via API key, skipping antiforgery validation");
                    await _next(context);
                    return;
                }

                // Allow public token issuance and explicit machine-compat routes to bypass CSRF.
                if (normalizedApiPath.StartsWith("/api/antiforgery", StringComparison.OrdinalIgnoreCase)
                    || normalizedApiPath.StartsWith("/api/account/login", StringComparison.OrdinalIgnoreCase)
                    || normalizedApiPath.StartsWith("/api/account/logout", StringComparison.OrdinalIgnoreCase)
                    || path.StartsWith("/hubs/", StringComparison.OrdinalIgnoreCase)
                    // Also allow Prowlarr-compatible indexer endpoints and system status
                    || IsVersionedIndexerOrSystemPath(path))
                {
                    _logger?.LogDebug("AntiforgeryMiddleware: path is whitelisted, skipping antiforgery validation");
                    await _next(context);
                    return;
                }

                try
                {
                    await _antiforgery.ValidateRequestAsync(context);
                }
                catch (AntiforgeryValidationException ex)
                {
                    // Never record token fragments or validation exceptions: malformed inputs
                    // and exception messages can contain complete credentials.
                    _logger?.LogWarning("Antiforgery validation failed. Method={Method}, HeaderPresent={HeaderPresent}, AntiforgeryCookiePresent={CookiePresent}, PrincipalAuthenticated={PrincipalAuthenticated}, ExceptionType={ExceptionType}",
                        method, context.Request.Headers.ContainsKey("X-XSRF-TOKEN"),
                        context.Request.Cookies.Keys.Any(key => key.StartsWith(".AspNetCore.Antiforgery", StringComparison.Ordinal)),
                        context.User?.Identity?.IsAuthenticated == true, ex.GetType().Name);

                    context.Response.StatusCode = StatusCodes.Status400BadRequest;
                    await context.Response.WriteAsJsonAsync(new { message = "Invalid or missing CSRF token" });
                    return;
                }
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

        private static bool IsVersionedIndexerOrSystemPath(string path)
            => !string.IsNullOrWhiteSpace(path) && VersionedIndexerOrSystemPathRegex.IsMatch(path);
    }
}
