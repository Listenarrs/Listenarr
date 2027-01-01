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
using System.Collections.Concurrent;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Serialization;
using Listenarr.Application.Realtime.JobEvents;

namespace Listenarr.Infrastructure.Realtime.JobEvents
{
    // Checks a command's or query's payload against the typed request its handler declares: a JSON object, no
    // field the request doesn't have, every required field there, each of the right type. Every problem found is
    // named by its field, so the page can show them all at once
    internal static class JobPayloadBinder
    {
        private const string PayloadField = "payload";
        private const string JsonPathPrefix = "$.";

        private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
        {
            // A null for a field that can't be null is a wrong payload, not a null reference later
            RespectNullableAnnotations = true,
        };

        // The fields of a request type never change: reflected once per type, not on every request
        private static readonly ConcurrentDictionary<Type, List<Field>> FieldsByType = new();

        // Called at startup (see JobEventHandlerValidation): a request type without a public constructor can't be bound,
        // and is found then rather than by the first request that asks for it
        public static void EnsureBindable(Type requestType) => FieldsOf(requestType);

        public static bool TryBind(
            Type requestType,
            JsonElement? payload,
            out object? request,
            out IReadOnlyList<JobFieldError> fieldErrors)
        {
            request = null;
            var element = payload is { ValueKind: not (JsonValueKind.Undefined or JsonValueKind.Null) } given
                ? given
                : JsonSerializer.SerializeToElement(new { });
            if (element.ValueKind != JsonValueKind.Object)
            {
                fieldErrors = [new JobFieldError(PayloadField, "The payload must be a JSON object.")];
                return false;
            }

            var found = new List<JobFieldError>();
            var fields = FieldsOf(requestType);
            var present = element.EnumerateObject().Select(property => property.Name).ToList();
            found.AddRange(present
                .Where(name => !fields.Any(field => NameEquals(field.Name, name)))
                .Select(name => new JobFieldError(name, "This field is not part of the request.")));
            found.AddRange(fields
                .Where(field => field.Required && !present.Any(name => NameEquals(field.Name, name)))
                .Select(field => new JobFieldError(field.Name, "This field is required.")));
            if (found.Count > 0)
            {
                fieldErrors = found.OrderBy(fieldError => fieldError.Field, StringComparer.Ordinal).ToList();
                return false;
            }

            try
            {
                request = element.Deserialize(requestType, Options);
                fieldErrors = [];
                return request != null;
            }
            catch (JsonException typeFailure)
            {
                fieldErrors =
                [
                    new JobFieldError(FieldOf(typeFailure), "The value is not valid for this field."),
                ];
                return false;
            }
        }

        private sealed record Field(string Name, bool Required);

        // The fields a request has: its constructor's parameters (required unless they have a default or accept
        // null) and its settable properties (never required)
        private static List<Field> FieldsOf(Type requestType) =>
            FieldsByType.GetOrAdd(requestType, ReflectFieldsOf);

        private static List<Field> ReflectFieldsOf(Type requestType)
        {
            var nullability = new NullabilityInfoContext();
            var constructor = requestType.GetConstructors()
                .OrderByDescending(candidate => candidate.GetParameters().Length)
                .FirstOrDefault()
                ?? throw new InvalidOperationException($"The request type {requestType.Name} has no public constructor.");
            var fields = new List<Field>();
            foreach (var parameter in constructor.GetParameters())
            {
                var property = requestType.GetProperty(parameter.Name!, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase);
                var acceptsNull = !parameter.ParameterType.IsValueType
                    && nullability.Create(parameter).WriteState != NullabilityState.NotNull
                    || Nullable.GetUnderlyingType(parameter.ParameterType) != null;
                fields.Add(new Field(JsonNameOf(property, parameter.Name!), !parameter.HasDefaultValue && !acceptsNull));
            }

            foreach (var property in requestType.GetProperties(BindingFlags.Public | BindingFlags.Instance))
                if (property.SetMethod is { IsPublic: true } && !fields.Any(field => NameEquals(field.Name, JsonNameOf(property, property.Name))))
                    fields.Add(new Field(JsonNameOf(property, property.Name), false));
            return fields;
        }

        private static string JsonNameOf(PropertyInfo? property, string fallback) =>
            property?.GetCustomAttribute<JsonPropertyNameAttribute>()?.Name
            ?? JsonNamingPolicy.CamelCase.ConvertName(fallback);

        // As the Web defaults read them: names match whatever the case
        private static bool NameEquals(string left, string right) =>
            string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

        private static string FieldOf(JsonException typeFailure) =>
            typeFailure.Path is { } path && path.StartsWith(JsonPathPrefix, StringComparison.Ordinal)
                ? path[JsonPathPrefix.Length..]
                : PayloadField;
    }
}
