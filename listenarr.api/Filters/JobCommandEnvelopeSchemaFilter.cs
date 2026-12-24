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
using Listenarr.Application.Realtime.JobEvents;
using Microsoft.OpenApi;
using Swashbuckle.AspNetCore.SwaggerGen;

namespace Listenarr.Api.Filters;

/// <summary>
/// The command envelope\x27s <c>resend</c> is a <c>bool?</c> only so the service can refuse a null with its own
/// error: left out is a first send, and a null is not accepted. The description says so with a plain boolean, so the
/// front end\x27s generated type does not allow a null.
/// </summary>
public sealed class JobCommandEnvelopeSchemaFilter : ISchemaFilter
{
    private const string ResendProperty = "resend";

    public void Apply(IOpenApiSchema schema, SchemaFilterContext context)
    {
        ArgumentNullException.ThrowIfNull(schema);
        ArgumentNullException.ThrowIfNull(context);
        if (context.Type != typeof(JobCommandEnvelope)) return;
        if (schema.Properties?.TryGetValue(ResendProperty, out var resend) == true && resend is OpenApiSchema resendSchema)
            resendSchema.Type = JsonSchemaType.Boolean;
    }
}
