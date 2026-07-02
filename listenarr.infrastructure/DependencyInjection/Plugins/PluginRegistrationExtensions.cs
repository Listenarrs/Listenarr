/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using Listenarr.Application.Plugins;
using Listenarr.Application.Plugins.Contracts;
using Listenarr.Infrastructure.Plugins;
using Microsoft.Extensions.DependencyInjection;

namespace Listenarr.Infrastructure.DependencyInjection.Plugins;

internal static class PluginRegistrationExtensions
{
    public static IServiceCollection AddPluginInfrastructure(this IServiceCollection services)
    {
        services.AddHttpClient(nameof(PluginRepositoryClient))
            .ConfigureHttpClient(client => client.Timeout = Timeout.InfiniteTimeSpan)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
            {
                AllowAutoRedirect = false,
                UseCookies = false,
                UseProxy = false,
                // Resolve and connect to the same validated public address on every new connection.
                ConnectCallback = ImageDownloadValidator.ConnectToValidatedAddressAsync
            });
        services.AddSingleton<IPluginRepositoryClient, PluginRepositoryClient>();
        services.AddSingleton<IPluginStore, PluginStore>();
        services.AddSingleton<PluginManager>();
        return services;
    }
}
