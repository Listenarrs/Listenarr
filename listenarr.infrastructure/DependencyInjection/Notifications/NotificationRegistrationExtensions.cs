/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */

using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using System.Net;

namespace Listenarr.Infrastructure.DependencyInjection.Notifications;

internal static class NotificationRegistrationExtensions
{
    public static IServiceCollection AddNotificationAndRealtimeServices(this IServiceCollection services)
    {
        // Framework HTTP logs include the path, which is a bearer credential for some providers.
        services.AddHttpClient(nameof(NotificationService))
            .ConfigureHttpClient((provider, client) =>
                client.Timeout = TimeSpan.FromSeconds(
                    provider.GetRequiredService<IOptions<ExternalRequestOptions>>().Value.TimeoutSeconds))
            // Notification deployments may require the system/environment HTTP proxy.
            .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler
            {
                AutomaticDecompression = DecompressionMethods.All,
                UseProxy = true
            });
        // The scope owns this factory-created client. Directly constructed services
        // continue to borrow their caller's client rather than dispose it.
        services.AddKeyedScoped<HttpClient>(nameof(NotificationService), (provider, _) =>
            provider.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(NotificationService)));
        services.AddScoped<NotificationService>(provider =>
            ActivatorUtilities.CreateInstance<NotificationService>(provider,
                provider.GetRequiredKeyedService<HttpClient>(nameof(NotificationService))));
        services.AddScoped<INotificationService>(provider =>
            provider.GetRequiredService<NotificationService>());
        services.AddSingleton<INotificationPayloadBuilder, NotificationPayloadBuilderAdapter>();
        services.AddSingleton<IDiscordBotService, DiscordBotService>();
        services.AddSingleton<IToastService, ToastService>();
        services.AddSingleton<IHubBroadcaster, SignalRHubBroadcaster>();
        services.AddSingleton<IRealtimeClientRegistry, SignalRClientRegistry>();
        services.AddHttpContextAccessor();
        return services;
    }
}
