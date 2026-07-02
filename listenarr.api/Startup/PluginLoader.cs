/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
using System.Reflection;
using Listenarr.Api.Plugins;
using Serilog;

namespace Listenarr.Api.Startup;

internal static class PluginLoader
{
    public static void AddListenarrPlugins(this WebApplicationBuilder builder, IReadOnlyList<Assembly> assemblies)
    {
        foreach (var assembly in assemblies.Distinct())
        {
            Type[] entries;
            try
            {
                // Inspecting constructors can also resolve missing dependencies.
                entries = assembly.GetExportedTypes().Where(type => typeof(IListenarrPlugin).IsAssignableFrom(type)
                    && !type.IsAbstract && !type.ContainsGenericParameters
                    && type.GetConstructor(Type.EmptyTypes) is not null).ToArray();
            }
            catch (Exception ex) when (ex is ReflectionTypeLoadException or TypeLoadException or IOException or BadImageFormatException)
            {
                Log.Warning("Ignoring an incompatible plugin assembly ({ExceptionType})", ex.GetType().Name);
                continue;
            }

            if (entries.Length == 0)
            {
                continue;
            }

            builder.Services.AddControllers().AddApplicationPart(assembly);
            foreach (var type in entries)
            {
                // A failed registration can leave a partially modified container. Fail startup
                // rather than serving requests with an unknown set of services.
                var plugin = (IListenarrPlugin)Activator.CreateInstance(type)!;
                plugin.ConfigureServices(builder.Services, builder.Configuration);
            }
        }
    }
}
