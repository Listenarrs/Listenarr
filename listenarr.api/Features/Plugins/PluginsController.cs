/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Listenarr.Api.Startup;
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

namespace Listenarr.Api.Features.Plugins;

/// <summary>Only an interactive administrator may authorize installing code into the host.</summary>
[ApiController]
[Route("api/v{version:apiVersion}/plugins")]
[TypeFilter(typeof(PluginManagementFilter))]
public sealed class PluginsController(PluginManager manager, IHostApplicationLifetime lifetime) : ControllerBase
{
    public sealed record PluginRepositoryRequest(string Url);
    public sealed record PluginInstallRequest(string Id, string Repository, string Version);

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct, [FromQuery] bool installedOnly = false)
        => Ok(await manager.ListAsync(ct, installedOnly));

    [HttpGet("repositories")]
    public async Task<IActionResult> ListRepositories(CancellationToken ct)
        => Ok(await manager.GetRepositoriesAsync(ct));

    [HttpPost("repositories")]
    public async Task<IActionResult> AddRepository([FromBody] PluginRepositoryRequest body, CancellationToken ct)
        => Ok(await manager.AddRepositoryAsync(body.Url, ct));

    [HttpDelete("repositories")]
    public async Task<IActionResult> RemoveRepository([FromQuery] string url, CancellationToken ct)
        => Ok(await manager.RemoveRepositoryAsync(url, ct));

    [HttpPost("install")]
    public async Task<IActionResult> Install([FromBody] PluginInstallRequest body, CancellationToken ct)
    {
        await manager.InstallAsync(body.Id, body.Repository, body.Version, ct);
        return RestartAfterResponse();
    }

    [HttpDelete("{id}")]
    public async Task<IActionResult> Uninstall(string id, CancellationToken ct)
    {
        await manager.UninstallAsync(id, ct);
        return RestartAfterResponse();
    }

    private IActionResult RestartAfterResponse()
    {
        // Only a committed change can request a restart. The callback owns no request-scoped state.
        Response.OnCompleted(static state =>
        {
            ((IHostApplicationLifetime)state).StopApplication();
            return Task.CompletedTask;
        }, lifetime);
        return Ok(new { restarting = true, instanceId = PluginAssets.InstanceId });
    }
}

internal sealed class PluginManagementFilter(IStartupConfigService config) : IAuthorizationFilter, IExceptionFilter
{
    public void OnAuthorization(AuthorizationFilterContext context)
    {
        if (!HttpSecurityRequestUtils.CanManagePlugins(context.HttpContext, config))
        {
            context.Result = new StatusCodeResult(StatusCodes.Status403Forbidden);
        }
    }

    public void OnException(ExceptionContext context)
    {
        if (context.Exception is PluginException error)
        {
            context.Result = new BadRequestObjectResult(new { code = "plugin_validation", message = error.Message });
            context.ExceptionHandled = true;
        }
    }
}
