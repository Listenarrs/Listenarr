/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
namespace Listenarr.Api.Plugins;

/// <summary>
/// A host extension implemented by trusted plugin assemblies. Implementations must be public,
/// concrete and have a public parameterless constructor. The host registers their controllers.
/// </summary>
public interface IListenarrPlugin
{
    /// <summary>Register services during host composition. Keep plugin state and migrations separate.</summary>
    void ConfigureServices(IServiceCollection services, IConfiguration configuration);
}
