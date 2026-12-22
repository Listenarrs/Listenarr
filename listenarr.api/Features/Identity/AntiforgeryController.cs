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
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Api.Features.Identity
{
    [ApiController]
    [Route("api/v{version:apiVersion}/antiforgery")]
    [Tags("Account")]
    public class AntiforgeryController : ControllerBase
    {
        private readonly IAntiforgery _antiforgery;
        private readonly ILogger<AntiforgeryController> _logger;

        public AntiforgeryController(IAntiforgery antiforgery, ILogger<AntiforgeryController> logger)
        {
            _antiforgery = antiforgery;
            _logger = logger;
        }

        /// <summary>
        /// Issue a new CSRF antiforgery token for the current session.
        /// </summary>
        /// <remarks>The token must be sent as a request header on subsequent state-changing requests.</remarks>
        /// <returns>An object containing the antiforgery request token.</returns>
        [HttpGet("token")]
        [AllowAnonymous]
        public IActionResult GetToken()
        {
            // Log minimal diagnostics about the principal we see when issuing a token.
            try
            {
                var user = HttpContext.User;
                var isAuthenticated = user?.Identity?.IsAuthenticated ?? false;
                _logger.LogInformation("Issuing antiforgery token. Authenticated={Authenticated}, HasAuthorizationHeader={HasAuthorizationHeader}, CookieHeaderPresent={CookieHeaderPresent}",
                    isAuthenticated, HttpContext.Request.Headers.ContainsKey("Authorization"),
                    HttpContext.Request.Headers.ContainsKey("Cookie"));
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogDebug("Failed to log antiforgery principal details ({ExceptionType})", ex.GetType().Name);
            }

            var tokens = _antiforgery.GetAndStoreTokens(HttpContext);
            return Ok(new { token = tokens.RequestToken });
        }
    }
}
