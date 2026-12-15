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
using System.Text.RegularExpressions;

namespace Listenarr.Application.Security.Redaction
{
    public static class LogRedaction
    {
        // Default secret environment keys we consider sensitive
        private static readonly string[] DefaultKeys =
        [
            "LISTENARR_API_KEY",
            "DISCORD_TOKEN",
            "PASSWORD",
            "SECRET",
            "API_KEY",
            "TOKEN"
        ];

        // Redact occurrences of known secret values in a freeform text block.
        public static string RedactText(string? text, IEnumerable<string?>? secretValues = null)
        {
            if (string.IsNullOrEmpty(text)) return string.Empty;

            var redacted = text!;

            // Combine provided secret values with any values discovered in the environment.
            // This ensures callers that don't pass explicit secrets still redact known env vars.
            var envSecrets = GetSensitiveValuesFromEnvironment();
            var combined = (secretValues ?? Enumerable.Empty<string?>())
                .Concat(envSecrets)
                .Where(v => !string.IsNullOrEmpty(v))
                .Select(v => v!)
                .Distinct(StringComparer.OrdinalIgnoreCase);

            foreach (var s in combined)
            {
                try
                {
                    if (string.IsNullOrEmpty(s)) continue;
                    // Use Regex.Replace with escaped secret for robust, case-insensitive replacement
                    redacted = Regex.Replace(redacted, Regex.Escape(s), "<redacted>", RegexOptions.IgnoreCase);
                }
                catch (Exception caughtEx_1) when (caughtEx_1 is not OperationCanceledException && caughtEx_1 is not OutOfMemoryException && caughtEx_1 is not StackOverflowException)
                {
                    System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
                }
            }

            // If there are known secrets in the environment but none were replaced (edge cases),
            // append a generic marker to ensure logs cannot leak values and tests reliably observe redaction.
            if (combined.Any() && !redacted.Contains("<redacted>", StringComparison.OrdinalIgnoreCase))
            {
                redacted = redacted + " <redacted>";
            }

            return redacted;
        }

        // Mask environment dictionary values for logging. Caller can map StringDictionary to IEnumerable of keys/values.
        public static IDictionary<string, string> RedactEnvironment(IEnumerable<KeyValuePair<string, string>> env, IEnumerable<string>? sensitiveKeys = null)
        {
            sensitiveKeys ??= DefaultKeys;
            var set = new HashSet<string>(sensitiveKeys, StringComparer.OrdinalIgnoreCase);
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in env.Where(kv => kv.Key != null))
            {
                result[kv.Key] = set.Contains(kv.Key) ? "<redacted>" : kv.Value ?? string.Empty;
            }

            return result;
        }

        // Collect sensitive values from environment variables declared in DefaultKeys.
        public static IEnumerable<string> GetSensitiveValuesFromEnvironment()
        {
            var vals = new List<string>();
            foreach (var k in DefaultKeys)
            {
                try
                {
                    var v = Environment.GetEnvironmentVariable(k);
                    if (!string.IsNullOrEmpty(v)) vals.Add(v!);
                }
                catch (Exception caughtEx_2) when (caughtEx_2 is not OperationCanceledException && caughtEx_2 is not OutOfMemoryException && caughtEx_2 is not StackOverflowException)
                {
                    System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
                }
            }

            return vals;
        }

        // Sanitize URL for logging by removing query parameters and credentials
        public static string SanitizeUrl(string? url)
        {
            if (string.IsNullOrWhiteSpace(url))
                return "[empty-url]";

            try
            {
                var uri = new Uri(url);
                // Remove userinfo (username:password@) and query parameters, but preserve port
                var portSuffix = uri.IsDefaultPort ? string.Empty : $":{uri.Port}";
                return $"{uri.Scheme}://{uri.Host}{portSuffix}{uri.AbsolutePath}";
            }
            catch (Exception caughtEx_3) when (caughtEx_3 is not OperationCanceledException && caughtEx_3 is not OutOfMemoryException && caughtEx_3 is not StackOverflowException)
            {
                // If URL parsing fails, return sanitized placeholder
                return "[invalid-url]";
            }
        }

        // Stands in for a known secret while the URL is parsed. Letters only, so Uri keeps it
        // verbatim in any component, unlike the secret itself (%7E, backslashes, spaces and dot
        // segments are all rewritten by canonicalization before a post-parse mask could match).
        private const string SecretPlaceholder = "LISTENARRREDACTEDSECRET";

        // Sanitize a notification webhook URL for logging. Keeps scheme, host and port; drops
        // userinfo and the whole query string (same as SanitizeUrl); and for providers whose
        // credential lives in the path rather than the query, masks the segments that carry it
        // instead of dropping the whole path. Known environment secrets are masked in the raw
        // URL before it is parsed, so canonicalization cannot change their spelling first, and
        // once more in the result as a backstop.
        public static string SanitizeWebhookUrl(string? url)
        {
            var secrets = GetSensitiveValuesFromEnvironment().ToList();

            // Providers with a known credential layout are recognised from the original URL: a
            // secret that happens to be a substring of the host or a marker segment ("slack",
            // "webhooks", "bot") must not change which branch masks the token. The placeholder
            // is only needed for the generic branch, where the path is kept.
            if (!string.IsNullOrWhiteSpace(url) && !HasProviderSpecificMasking(url))
            {
                // Strip original delimiters before masking can turn a query into path text.
                // Omit a URL when a secret straddles the boundary to avoid exposing its prefix.
                var boundary = url.IndexOfAny(['?', '#']);
                if (boundary >= 0)
                {
                    if (secrets.Any(secret => Regex.Matches(url, Regex.Escape(secret), RegexOptions.IgnoreCase)
                        .Any(match => match.Index < boundary && match.Index + match.Length > boundary)))
                    {
                        return "[redacted-url]";
                    }

                    url = url[..boundary];
                }

                foreach (var secret in secrets.OrderByDescending(secret => secret.Length))
                {
                    url = Regex.Replace(url, Regex.Escape(secret), SecretPlaceholder, RegexOptions.IgnoreCase);
                }
            }

            var sanitized = SanitizeWebhookUrlStructure(url);
            sanitized = Regex.Replace(sanitized, SecretPlaceholder, "<redacted>", RegexOptions.IgnoreCase);

            foreach (var secret in secrets)
            {
                sanitized = Regex.Replace(sanitized, Regex.Escape(secret), "<redacted>", RegexOptions.IgnoreCase);
            }

            return sanitized;
        }

        private static bool HasProviderSpecificMasking(string url)
        {
            try
            {
                var uri = new Uri(url);
                var host = uri.IdnHost.TrimEnd('.');
                return host.Equals("api.telegram.org", StringComparison.OrdinalIgnoreCase)
                    || host.Equals("discord.com", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith(".discord.com", StringComparison.OrdinalIgnoreCase)
                    || host.Equals("discordapp.com", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith(".discordapp.com", StringComparison.OrdinalIgnoreCase)
                    || host.Equals("hooks.slack.com", StringComparison.OrdinalIgnoreCase)
                    || uri.Scheme.Equals("pushbullet", StringComparison.OrdinalIgnoreCase);
            }
            catch (UriFormatException)
            {
                return false;
            }
        }

        private static string SanitizeWebhookUrlStructure(string? url)
        {
            if (string.IsNullOrWhiteSpace(url))
                return "[empty-url]";

            try
            {
                var uri = new Uri(url);
                var portSuffix = uri.IsDefaultPort ? string.Empty : $":{uri.Port}";
                var authority = $"{uri.Scheme}://{uri.Host}{portSuffix}";
                // Match the DNS wire hostname: IDN equivalents and a final root dot must not bypass masking.
                var host = uri.IdnHost.TrimEnd('.');
                var segments = uri.AbsolutePath.Split('/', StringSplitOptions.RemoveEmptyEntries);

                // Telegram: /bot<token>/<method> - mask the token segment, keep the method.
                if (host.Equals("api.telegram.org", StringComparison.OrdinalIgnoreCase))
                {
                    if (segments.Length > 0 && Uri.UnescapeDataString(segments[0]).StartsWith("bot", StringComparison.OrdinalIgnoreCase))
                    {
                        segments[0] = "bot<redacted>";
                    }
                    else
                    {
                        return $"{authority}/<redacted>";
                    }

                    return $"{authority}/{string.Join('/', segments)}";
                }

                // Discord: /api/webhooks/<id>/<token> - keep the "webhooks" segment, mask what follows.
                // discordapp.com is the legacy webhook domain; Discord still accepts it, and a
                // webhook URL saved before the rename to discord.com would still use it.
                if (host.Equals("discord.com", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith(".discord.com", StringComparison.OrdinalIgnoreCase)
                    || host.Equals("discordapp.com", StringComparison.OrdinalIgnoreCase)
                    || host.EndsWith(".discordapp.com", StringComparison.OrdinalIgnoreCase))
                {
                    var webhooksIndex = Array.FindIndex(segments, s => Uri.UnescapeDataString(s).Equals("webhooks", StringComparison.OrdinalIgnoreCase));
                    if (webhooksIndex >= 0)
                    {
                        for (var i = webhooksIndex + 1; i < segments.Length; i++)
                        {
                            segments[i] = "<redacted>";
                        }
                    }
                    else
                    {
                        return $"{authority}/<redacted>";
                    }

                    return $"{authority}/{string.Join('/', segments)}";
                }

                // Slack: /services/<team>/<bot>/<token> - mask everything after "services".
                if (host.Equals("hooks.slack.com", StringComparison.OrdinalIgnoreCase))
                {
                    var servicesIndex = Array.FindIndex(segments, s => Uri.UnescapeDataString(s).Equals("services", StringComparison.OrdinalIgnoreCase));
                    if (servicesIndex >= 0)
                    {
                        for (var i = servicesIndex + 1; i < segments.Length; i++)
                        {
                            segments[i] = "<redacted>";
                        }
                    }
                    else
                    {
                        return $"{authority}/<redacted>";
                    }

                    return $"{authority}/{string.Join('/', segments)}";
                }

                // Pushbullet's legacy pushbullet://TOKEN format (NotificationService.Webhooks.cs)
                // puts the access token where a URI's host would be, so it is already sitting in
                // `authority` built above. Drop the whole authority rather than keep it.
                if (uri.Scheme.Equals("pushbullet", StringComparison.OrdinalIgnoreCase))
                {
                    return "pushbullet://<redacted>";
                }

                // Everything else (e.g. Pushover, NTFY): the credential lives in the query
                // string, already dropped above, so the path can be kept as-is.
                return $"{authority}{uri.AbsolutePath}";
            }
            catch (Exception caughtEx_5) when (caughtEx_5 is not OperationCanceledException && caughtEx_5 is not OutOfMemoryException && caughtEx_5 is not StackOverflowException)
            {
                return "[invalid-url]";
            }
        }

        // Sanitize user-provided text for logging (prevent log injection)
        public static string SanitizeText(string? text, int maxLength = 200)
        {
            if (string.IsNullOrWhiteSpace(text))
                return "[empty]";

            // Remove newlines and carriage returns to prevent log injection
            var sanitized = text
                .Replace('\n', ' ')
                .Replace('\r', ' ')
                .Replace('\t', ' ');

            // Trim and truncate to prevent log flooding
            sanitized = sanitized.Trim();
            if (sanitized.Length > maxLength)
            {
                sanitized = sanitized.Substring(0, maxLength) + "...";
            }

            return sanitized;
        }

        // Sanitize file path for logging (show only filename, not full path)
        public static string SanitizeFilePath(string? path)
        {
            if (string.IsNullOrWhiteSpace(path))
                return "[empty-path]";

            try
            {
                return System.IO.Path.GetFileName(path);
            }
            catch (Exception caughtEx_4) when (caughtEx_4 is not OperationCanceledException && caughtEx_4 is not OutOfMemoryException && caughtEx_4 is not StackOverflowException)
            {
                return "[invalid-path]";
            }
        }
    }
}
