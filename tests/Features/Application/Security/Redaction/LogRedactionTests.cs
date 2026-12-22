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
namespace Listenarr.Tests.Features.Application.Security.Redaction
{
    [Collection(ProcessEnvironmentCollection.Name)]
    public class LogRedactionTests
    {
        [Fact]
        public void RedactText_ReplacesSensitiveEnvironmentValues()
        {
            var key = "LISTENARR_API_KEY";
            var secret = "supersecret-TEST-123";
            try
            {
                Environment.SetEnvironmentVariable(key, secret);

                var inputs = new[]
                {
                    $"This is a log line containing the secret: {secret}",
                    $"Multiple {secret} occurrences {secret}"
                };

                foreach (var input in inputs)
                {
                    var redacted = LogRedaction.RedactText(input, LogRedaction.GetSensitiveValuesFromEnvironment());
                    Assert.DoesNotContain(secret, redacted);
                    Assert.Contains("<redacted>", redacted);
                }
            }
            finally
            {
                Environment.SetEnvironmentVariable(key, null);
            }
        }

        [Fact]
        public void GetSensitiveValuesFromEnvironment_ReturnsSetVariables()
        {
            var key = "LISTENARR_API_KEY";
            var secret = "env-secret-XYZ";
            try
            {
                Environment.SetEnvironmentVariable(key, secret);
                var vals = LogRedaction.GetSensitiveValuesFromEnvironment();
                Assert.Contains(secret, vals);
            }
            finally
            {
                Environment.SetEnvironmentVariable(key, null);
            }
        }

        [Fact]
        public void RedactText_UnmatchedTextDoesNotClaimRedaction()
        {
            Assert.Equal("public diagnostic", LogRedaction.RedactText("public diagnostic", ["different-credential"]));
        }

        [Fact]
        public void RedactText_MasksOverlappingSecretsWithoutLeavingFragments()
        {
            Assert.Equal("prefix <redacted> suffix", LogRedaction.RedactText(
                "prefix abcdef suffix", ["abc", "bcdef"]));
        }

        [Fact]
        public void RedactText_MasksCommonEncodedRepresentations()
        {
            const string secret = "private key+/=";
            var encoded = Uri.EscapeDataString(secret);
            var input = string.Join(" ", secret, encoded, Uri.EscapeDataString(encoded),
                System.Net.WebUtility.UrlEncode(secret),
                System.Text.Json.JsonEncodedText.Encode(secret).ToString());
            Assert.Equal("<redacted> <redacted> <redacted> <redacted> <redacted>",
                LogRedaction.RedactText(input, [secret]));
        }

        [Fact]
        public void SanitizeUrl_OmitsEnvironmentSecretInHostAndPreservesUnrelatedOrigin()
        {
            const string key = "TOKEN";
            var previous = Environment.GetEnvironmentVariable(key);
            try
            {
                Environment.SetEnvironmentVariable(key, "host-private-marker");
                Assert.Equal("[redacted-url]",
                    LogRedaction.SanitizeWebhookUrl("https://host-private-marker.example/hook"));
                Assert.Equal("https://example.com",
                    LogRedaction.SanitizeUrl("https://example.com/host-private-marker"));
            }
            finally
            {
                Environment.SetEnvironmentVariable(key, previous);
            }
        }

        [Fact]
        public void ExceptionDiagnostics_PreserveSafeMetadataWithoutRemoteText()
        {
            const string secret = "exception-private-marker";
            var inner = new System.Net.Sockets.SocketException((int)System.Net.Sockets.SocketError.ConnectionRefused);
            var exception = new HttpRequestException(secret, inner, System.Net.HttpStatusCode.ServiceUnavailable);
            exception.Data["remote"] = secret;

            var details = ExceptionLogDiagnostics.Describe(exception, [typeof(ExceptionLogDiagnostics).Assembly]);

            Assert.Equal(nameof(HttpRequestException), details.Type);
            Assert.Equal(503, details.HttpStatus);
            Assert.Equal((int)System.Net.Sockets.SocketError.ConnectionRefused, details.SocketError);
            Assert.DoesNotContain(secret, System.Text.Json.JsonSerializer.Serialize(details));
        }

        [Theory]
        [InlineData("https://indexer.example/api?t=search&apikey=private-token", "https://indexer.example/api")]
        [InlineData("https://indexer.example/private-token/api?t=search", "https://indexer.example/<redacted>/api")]
        [InlineData("https://indexer.example/private-token", "https://indexer.example/<redacted>")]
        public void EndpointDiagnostics_PreserveOnlyKnownRoute(string url, string expected)
        {
            Assert.Equal(expected, LogRedaction.SanitizeEndpointUrl(url, DiagnosticHttpRoute.IndexerApi));
        }
    }
}
