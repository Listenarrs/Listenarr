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
using System.Net;
using System.Text.Json.Nodes;

namespace Listenarr.Tests.Features.Application.Security.Redaction
{
    [Collection(ProcessEnvironmentCollection.Name)]
    public class SecurityRedactionTests
    {
        [Fact]
        public async Task NotificationService_LogsAreRedacted_WhenResponseContainsSensitiveValue()
        {
            // Arrange
            var secret = "MY_SUPER_SECRET_KEY";
            Environment.SetEnvironmentVariable("LISTENARR_API_KEY", secret);

            var webhookUrl = "https://discord.com/api/webhooks/test";
            var trigger = "book-added";
            var data = new { id = 1, title = "Redaction Test" };
            var enabledTriggers = new List<string> { trigger };

            string? capturedLog = null;

            var mockHandler = new Mock<HttpMessageHandler>();
            using var errorResponse = new HttpResponseMessage(HttpStatusCode.InternalServerError)
            {
                Content = new StringContent($"Error body includes secret: {secret}")
            };
            mockHandler
                .Protected()
                .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                .ReturnsAsync(errorResponse);

            using var httpClient = new HttpClient(mockHandler.Object);

            var mockConfigService = new Mock<IConfigurationService>();
            mockConfigService.Setup(x => x.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });

            var mockLogger = new Mock<ILogger<NotificationService>>();
            mockLogger
                .Setup(l => l.Log(It.IsAny<LogLevel>(), It.IsAny<EventId>(), It.IsAny<It.IsAnyType>(), It.IsAny<Exception?>(), (Func<It.IsAnyType, Exception?, string>)It.IsAny<object>()))
                .Callback(new InvocationAction(invocation =>
                {
                    var formatter = invocation.Arguments[4] as Func<object, Exception?, string>;
                    var state = invocation.Arguments[2];
                    if (formatter != null)
                        capturedLog = formatter.Invoke(state!, null);
                    else
                    {
                        // Try to extract the structured 'Body' value from the state object
                        if (state is System.Collections.IEnumerable enm)
                        {
                            foreach (var kv in enm)
                            {
                                if (kv is System.Collections.Generic.KeyValuePair<string, object> pair && string.Equals(pair.Key, "Body", StringComparison.OrdinalIgnoreCase))
                                {
                                    capturedLog = pair.Value?.ToString();
                                    break;
                                }
                            }
                        }
                        // Last-resort: fallback to ToString()
                        if (capturedLog == null) capturedLog = state?.ToString();
                    }
                }));

            var services = new ServiceCollection();
            services.AddSingleton<INotificationPayloadBuilder, NotificationPayloadBuilderAdapter>();
            var provider = services.BuildServiceProvider();
            var payloadBuilder = provider.GetRequiredService<INotificationPayloadBuilder>();
            var service = new NotificationService(httpClient, mockLogger.Object, mockConfigService.Object, payloadBuilder, Mock.Of<IRequestContextAccessor>());

            // Act
            await service.SendNotificationAsync(trigger, data, webhookUrl, enabledTriggers);

            // Assert
            Assert.NotNull(capturedLog);
            Assert.Contains("<redacted>", capturedLog);
        }

        [Fact]
        public async Task DiscordController_LogsAreRedacted_WhenTokenValidationFails()
        {
            // Arrange
            var secret = "BOT_TOKEN_123+/=";

            var mockConfig = new Mock<IConfigurationService>();
            var appSettings = new ApplicationSettings
            {
                DiscordBotToken = secret,
                DiscordApplicationId = "app123",
                DiscordGuildId = null
            };
            mockConfig.Setup(x => x.GetApplicationSettingsAsync()).ReturnsAsync(appSettings);

            var handler = new Mock<HttpMessageHandler>();
            int calls = 0;
            handler
                .Protected()
                .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                .ReturnsAsync((HttpRequestMessage req, CancellationToken ct) =>
                {
                    // First call returns 200 OK (pre-check) - second call returns Unauthorized so
                    // the controller will proceed to the branch that logs the redacted body.
                    if (req.RequestUri!.ToString().Contains("users/@me"))
                    {
                        var current = System.Threading.Interlocked.Increment(ref calls);
                        if (current == 1)
                        {
                            return new HttpResponseMessage(HttpStatusCode.OK)
                            {
                                Content = new StringContent("{}")
                            };
                        }

                        return new HttpResponseMessage(HttpStatusCode.InternalServerError)
                        {
                            Content = new StringContent($"Invalid token: {Uri.EscapeDataString(secret)}")
                        };
                    }

                    return new HttpResponseMessage(HttpStatusCode.NotFound);
                });

            using var httpClient = new HttpClient(handler.Object);
            var mockFactory = new Mock<IHttpClientFactory>();
            mockFactory.Setup(f => f.CreateClient(It.IsAny<string>())).Returns(httpClient);

            string? capturedLog = null;
            var mockLogger = new Mock<ILogger<DiscordController>>();
            mockLogger
                .Setup(l => l.Log(It.IsAny<LogLevel>(), It.IsAny<EventId>(), It.IsAny<It.IsAnyType>(), It.IsAny<Exception?>(), (Func<It.IsAnyType, Exception?, string>)It.IsAny<object>()))
                .Callback(new InvocationAction(invocation =>
                {
                    var formatter = invocation.Arguments[4] as Func<object, Exception?, string>;
                    var state = invocation.Arguments[2];
                    if (formatter != null)
                        capturedLog = formatter.Invoke(state!, null);
                    else
                    {
                        if (state is System.Collections.IEnumerable enm)
                        {
                            foreach (var kv in enm)
                            {
                                if (kv is System.Collections.Generic.KeyValuePair<string, object> pair && string.Equals(pair.Key, "Body", StringComparison.OrdinalIgnoreCase))
                                {
                                    capturedLog = pair.Value?.ToString();
                                    break;
                                }
                            }
                        }
                        if (capturedLog == null) capturedLog = state?.ToString();
                    }
                }));

            var controller = new DiscordController(mockConfig.Object, mockFactory.Object, mockLogger.Object, Mock.Of<IDiscordBotService>(), Mock.Of<IProcessRunner>(), Mock.Of<IApplicationPathService>(), new LocalFileSystem());

            // Act
            var response = await controller.GetStatus();
            var responseJson = System.Text.Json.JsonSerializer.Serialize(((Microsoft.AspNetCore.Mvc.ObjectResult)response).Value);
            Assert.DoesNotContain(secret, responseJson);
            Assert.DoesNotContain(Uri.EscapeDataString(secret), responseJson);
            Assert.DoesNotContain("\"body\"", responseJson);

            // Assert
            Assert.NotNull(capturedLog);
            Assert.Contains("response body omitted", capturedLog);
            Assert.DoesNotContain(secret, capturedLog);
            Assert.DoesNotContain(Uri.EscapeDataString(secret), capturedLog);
        }

        [Theory]
        [InlineData(0, "v26.12.1", "", false, "v26.12.1", null)]
        [InlineData(1, "synthetic-output-secret", "synthetic-error-secret", false, null, "Node.js returned an error")]
        [InlineData(-1, "synthetic-output-secret", "synthetic-error-secret", true, null, "Node.js version check timed out")]
        public async Task DiscordDiagnostics_DoesNotExposeProcessOutput(int exitCode, string stdout, string stderr, bool timedOut, string? expectedVersion, string? expectedError)
        {
            var runner = new Mock<IProcessRunner>();
            runner.Setup(r => r.RunAsync(It.IsAny<System.Diagnostics.ProcessStartInfo>(), It.IsAny<int>(), It.IsAny<CancellationToken>()))
                .ReturnsAsync(new ProcessResult(exitCode, stdout, stderr, timedOut));
            var paths = new Mock<IApplicationPathService>();
            paths.SetupGet(p => p.ContentRootPath).Returns(Path.GetTempPath());
            paths.SetupGet(p => p.DiscordBotRootPath).Returns(Path.GetTempPath());
            var controller = new DiscordController(Mock.Of<IConfigurationService>(), Mock.Of<IHttpClientFactory>(),
                Mock.Of<ILogger<DiscordController>>(), Mock.Of<IDiscordBotService>(), runner.Object, paths.Object, new LocalFileSystem());
            var response = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(await controller.Diagnostics());
            var json = JsonNode.Parse(System.Text.Json.JsonSerializer.Serialize(response.Value))!;
            Assert.Equal(expectedVersion, json["nodeVersion"]?.GetValue<string>());
            Assert.Equal(expectedError, json["nodeError"]?.GetValue<string>());
            Assert.DoesNotContain("synthetic-output-secret", json.ToJsonString());
            Assert.DoesNotContain("synthetic-error-secret", json.ToJsonString());
        }

        private static Mock<ILogger<NotificationService>> CreateCapturingLogger(List<string> capturedLogs)
        {
            var mockLogger = new Mock<ILogger<NotificationService>>();
            mockLogger
                .Setup(l => l.Log(It.IsAny<LogLevel>(), It.IsAny<EventId>(), It.IsAny<It.IsAnyType>(), It.IsAny<Exception?>(), (Func<It.IsAnyType, Exception?, string>)It.IsAny<object>()))
                .Callback(new InvocationAction(invocation =>
                {
                    var formatter = invocation.Arguments[4] as Func<object, Exception?, string>;
                    var state = invocation.Arguments[2];
                    if (formatter != null)
                    {
                        capturedLogs.Add(formatter.Invoke(state!, null));
                    }
                    else if (state != null)
                    {
                        capturedLogs.Add(state.ToString() ?? string.Empty);
                    }
                }));
            return mockLogger;
        }

        // These three tests pin down the actual call sites in NotificationService.Webhooks.cs:
        // if any of them regressed to LogRedaction.RedactText(webhookUrl, GetSensitiveValuesFromEnvironment())
        // (the environment-only helper the bug report is about), the credential below is not an
        // environment value, so it would sail straight through into the captured log line and these
        // assertions would fail.
        [Fact]
        public async Task NotificationService_PushoverSuccessLog_DoesNotLeakTokenOrUser()
        {
            var token = "pushover-app-token-not-an-env-secret";
            var user = "pushover-user-key-not-an-env-secret";
            var webhookUrl = $"https://api.pushover.net/1/messages.json?token={token}&user={user}";

            using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("1") };
            var handler = new Mock<HttpMessageHandler>();
            handler
                .Protected()
                .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                .ReturnsAsync(response);

            using var httpClient = new HttpClient(handler.Object);

            var mockConfigService = new Mock<IConfigurationService>();
            mockConfigService.Setup(x => x.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });

            var services = new ServiceCollection();
            services.AddSingleton<INotificationPayloadBuilder, NotificationPayloadBuilderAdapter>();
            var payloadBuilder = services.BuildServiceProvider().GetRequiredService<INotificationPayloadBuilder>();

            var capturedLogs = new List<string>();
            var mockLogger = CreateCapturingLogger(capturedLogs);

            var service = new NotificationService(httpClient, mockLogger.Object, mockConfigService.Object, payloadBuilder, Mock.Of<IRequestContextAccessor>());

            await service.SendNotificationAsync("book-added", new { id = 1, title = "Pushover Test" }, webhookUrl, new List<string> { "book-added" });

            var sendLog = Assert.Single(capturedLogs, l => l.Contains("Sending Pushover POST", StringComparison.Ordinal));
            Assert.DoesNotContain(token, sendLog);
            Assert.DoesNotContain(user, sendLog);
            // The form body (token=/user=) must be dropped entirely, not merely redacted.
            Assert.DoesNotContain("Body", sendLog, StringComparison.Ordinal);
        }

        [Fact]
        public async Task NotificationService_TelegramSuccessLog_DoesNotLeakBotToken()
        {
            var token = "123456789:telegram-bot-token-not-an-env-secret";
            var webhookUrl = $"https://api.telegram.org/bot{token}/sendMessage?chat_id=987654321";

            using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"ok\":true}") };
            var handler = new Mock<HttpMessageHandler>();
            handler
                .Protected()
                .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                .ReturnsAsync(response);

            using var httpClient = new HttpClient(handler.Object);

            var mockConfigService = new Mock<IConfigurationService>();
            mockConfigService.Setup(x => x.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });

            var services = new ServiceCollection();
            services.AddSingleton<INotificationPayloadBuilder, NotificationPayloadBuilderAdapter>();
            var payloadBuilder = services.BuildServiceProvider().GetRequiredService<INotificationPayloadBuilder>();

            var capturedLogs = new List<string>();
            var mockLogger = CreateCapturingLogger(capturedLogs);

            var service = new NotificationService(httpClient, mockLogger.Object, mockConfigService.Object, payloadBuilder, Mock.Of<IRequestContextAccessor>());

            await service.SendNotificationAsync("book-added", new { id = 1, title = "Telegram Test" }, webhookUrl, new List<string> { "book-added" });

            var sendLog = Assert.Single(capturedLogs, l => l.Contains("Sending Telegram POST", StringComparison.Ordinal));
            Assert.DoesNotContain(token, sendLog);
            Assert.Contains("https://api.telegram.org", sendLog);
        }

        [Fact]
        public async Task NotificationService_DiscordHttpErrorLog_DoesNotLeakWebhookIdOrToken()
        {
            var id = "222333444555666777";
            var token = "discord-webhook-token-not-an-env-secret";
            var webhookUrl = $"https://discord.com/api/webhooks/{id}/{token}";

            var handler = new Mock<HttpMessageHandler>();
            handler
                .Protected()
                .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                .ThrowsAsync(new HttpRequestException("simulated network failure"));

            using var httpClient = new HttpClient(handler.Object);

            var mockConfigService = new Mock<IConfigurationService>();
            mockConfigService.Setup(x => x.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });

            var mockPayloadBuilder = new Mock<INotificationPayloadBuilder>();
            mockPayloadBuilder
                .Setup(p => p.CreateDiscordPayloadWithAttachmentAsync(
                    It.IsAny<string>(), It.IsAny<object>(), It.IsAny<string?>(), It.IsAny<HttpClient>(), It.IsAny<IRequestContextAccessor?>(),
                    It.IsAny<Action<string>?>(), It.IsAny<Action<Exception, string>?>(), It.IsAny<string?>()))
                .ReturnsAsync((new JsonObject { ["content"] = "test" }, (NotificationAttachmentInfo?)null));

            var capturedLogs = new List<string>();
            var mockLogger = CreateCapturingLogger(capturedLogs);

            var service = new NotificationService(httpClient, mockLogger.Object, mockConfigService.Object, mockPayloadBuilder.Object, Mock.Of<IRequestContextAccessor>());

            await service.SendNotificationAsync("book-added", new { id = 1, title = "Discord Test" }, webhookUrl, new List<string> { "book-added" });

            var errorLog = Assert.Single(capturedLogs, l => l.Contains("HTTP error sending Discord notification", StringComparison.Ordinal));
            Assert.DoesNotContain(id, errorLog);
            Assert.DoesNotContain(token, errorLog);
            Assert.Contains("https://discord.com", errorLog);
        }

        [Fact]
        public async Task NotificationService_GenericWebhookLog_MasksPathTokenThatIsAlsoAnEnvironmentSecret()
        {
            var token = "generic-path-token-not-a-real-secret";
            var webhookUrl = $"https://example.com/hooks/{token}";
            var previous = Environment.GetEnvironmentVariable("TOKEN");

            try
            {
                Environment.SetEnvironmentVariable("TOKEN", token);

                using var response = new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("ok") };
                var handler = new Mock<HttpMessageHandler>();
                handler
                    .Protected()
                    .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
                    .ReturnsAsync(response);

                using var httpClient = new HttpClient(handler.Object);

                var mockConfigService = new Mock<IConfigurationService>();
                mockConfigService.Setup(x => x.GetStartupConfigAsync()).ReturnsAsync(new StartupConfig { UrlBase = "https://listenarr.example.com" });

                var services = new ServiceCollection();
                services.AddSingleton<INotificationPayloadBuilder, NotificationPayloadBuilderAdapter>();
                var payloadBuilder = services.BuildServiceProvider().GetRequiredService<INotificationPayloadBuilder>();

                var capturedLogs = new List<string>();
                var mockLogger = CreateCapturingLogger(capturedLogs);

                var service = new NotificationService(httpClient, mockLogger.Object, mockConfigService.Object, payloadBuilder, Mock.Of<IRequestContextAccessor>());

                await service.SendNotificationAsync("book-added", new { id = 1, title = "Generic Test" }, webhookUrl, new List<string> { "book-added" });

                var sendLog = Assert.Single(capturedLogs, l => l.Contains("Sending Generic POST", StringComparison.Ordinal));
                Assert.DoesNotContain(token, sendLog);
                // A generic webhook authority can itself be a capability.
                Assert.Contains("[webhook destination omitted]", sendLog);
                Assert.DoesNotContain("https://example.com", sendLog);
            }
            finally
            {
                Environment.SetEnvironmentVariable("TOKEN", previous);
            }
        }
    }
}
