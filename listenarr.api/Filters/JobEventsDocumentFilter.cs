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
using System.Text.Json.Nodes;
using Listenarr.Application.Realtime.JobEvents;
using Microsoft.OpenApi;
using Swashbuckle.AspNetCore.SwaggerGen;

namespace Listenarr.Api.Filters;

/// <summary>
/// Lists the typed requests and responses of every job type's commands and queries in the API description, so
/// the front end's generated types stay as strict as with a controller of its own. Each class gets its schema,
/// and the document's <c>x-job-events</c> extension maps <c>jobType → commands/queries → name → request and
/// response schema</c>.
/// </summary>
public sealed class JobEventsDocumentFilter(IServiceScopeFactory scopeFactory) : IDocumentFilter
{
    public const string ExtensionName = "x-job-events";
    private const string RequestKey = "request";
    private const string ResponseKey = "response";

    public void Apply(OpenApiDocument swaggerDoc, DocumentFilterContext context)
    {
        ArgumentNullException.ThrowIfNull(swaggerDoc);
        ArgumentNullException.ThrowIfNull(context);

        using var scope = scopeFactory.CreateScope();
        var jobTypes = new JsonObject();
        foreach (var handler in scope.ServiceProvider.GetServices<IJobEventHandler>())
        {
            var commands = new JsonObject();
            foreach (var command in handler.Commands)
                commands[command.Name] = Describe(command.RequestType, command.ResponseType, context);
            var queries = new JsonObject();
            foreach (var query in handler.Queries)
                queries[query.Name] = Describe(query.RequestType, query.ResponseType, context);
            // The service's own queries, answered for every job type
            queries[JobEventQueryNames.Replay] = Describe(typeof(JobEventReplayQuery), typeof(JobEventReplayAnswer), context);
            queries[JobEventQueryNames.Latest] = Describe(typeof(JobEventLatestQuery), typeof(JobEventLatestAnswer), context);
            jobTypes[handler.JobType] = new JsonObject { ["commands"] = commands, ["queries"] = queries };
        }

        // The refusal body every command and query may answer with
        context.SchemaGenerator.GenerateSchema(typeof(JobEventError), context.SchemaRepository);
        swaggerDoc.Extensions ??= new Dictionary<string, IOpenApiExtension>();
        swaggerDoc.Extensions[ExtensionName] = new JsonNodeExtension(jobTypes);
    }

    private static JsonObject Describe(Type requestType, Type responseType, DocumentFilterContext context) =>
        new()
        {
            [RequestKey] = SchemaIdOf(requestType, context),
            [ResponseKey] = SchemaIdOf(responseType, context),
        };

    // The schema is generated into the document's components under the id the generator gives it
    private static string SchemaIdOf(Type type, DocumentFilterContext context)
    {
        var schema = context.SchemaGenerator.GenerateSchema(type, context.SchemaRepository);
        return (schema as OpenApiSchemaReference)?.Reference.Id ?? (type.FullName ?? type.Name);
    }
}
