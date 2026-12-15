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
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Extensions.Logging;

namespace Listenarr.Infrastructure.Notifications.Discord
{
    public class DiscordBotService : IDiscordBotService
    {
        private readonly ILogger<DiscordBotService> _logger;
        private readonly IStartupConfigService _startupConfigService;
        private readonly IApplicationPathService _applicationPathService;
        private readonly IRequestContextAccessor _requestContextAccessor;
        private readonly IProcessRunner? _processRunner;
        private string? _botApiKey;
        private Process? _botProcess;
        private readonly Lock _processLock = new();

        public DiscordBotService(
            ILogger<DiscordBotService> logger,
            IStartupConfigService startupConfigService,
            IApplicationPathService applicationPathService,
            IRequestContextAccessor requestContextAccessor,
            IProcessRunner? processRunner = null)
        {
            _logger = logger;
            _startupConfigService = startupConfigService;
            _applicationPathService = applicationPathService;
            _requestContextAccessor = requestContextAccessor;
            _processRunner = processRunner;
        }

        public async Task<bool> StartBotAsync()
        {
            lock (_processLock)
            {
                // Clear the process reference if it has exited
                if (_botProcess != null && _botProcess.HasExited)
                {
                    _botProcess = null;
                }

                if (_botProcess != null && !_botProcess.HasExited)
                {
                    _logger.LogInformation("Bot is already running");
                    return true;
                }
            }

            try
            {
                var botDirectory = _applicationPathService.DiscordBotRootPath;
                if (!Directory.Exists(botDirectory))
                {
                    _logger.LogError("Discord bot directory not found at {Path}", botDirectory);
                    return false;
                }

                var indexJsPath = Path.Join(botDirectory, "index.js");
                if (!File.Exists(indexJsPath))
                {
                    _logger.LogError("Discord bot index.js not found at {Path}", indexJsPath);
                    return false;
                }

                var startInfo = new ProcessStartInfo
                {
                    FileName = RuntimeInformation.IsOSPlatform(OSPlatform.Windows) ? "cmd.exe" : "bash",
                    WorkingDirectory = botDirectory,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    CreateNoWindow = true
                };

                // Determine the Listenarr API URL with proper fallbacks for Docker
                var listenarrUrl = GetListenarrUrl();

                _logger.LogInformation("Starting Discord bot with configured LISTENARR_URL");
                startInfo.EnvironmentVariables["LISTENARR_URL"] = listenarrUrl;

                // Pass the server API key into the helper process so it can authenticate
                // programmatic requests (realtime negotiate, settings fetch, etc.). Only set
                // when an API key is present in the startup config to avoid sending empty
                // values into the child environment.
                try
                {
                    var cfg = _startupConfigService.GetConfig();
                    if (cfg != null && !string.IsNullOrWhiteSpace(cfg.ApiKey))
                    {
                        _botApiKey = cfg.ApiKey;
                        startInfo.EnvironmentVariables["LISTENARR_API_KEY"] = _botApiKey;
                        _logger.LogInformation("Passing LISTENARR_API_KEY to bot process (present=true)");
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                {
                    _logger.LogWarning("Failed to read startup config for API key passthrough ({ExceptionType})", ex.GetType().Name);
                }

                startInfo.Arguments = RuntimeInformation.IsOSPlatform(OSPlatform.Windows) ? "/c node index.js" : "-c \"node index.js\"";

                _logger.LogInformation("Starting Discord bot with command: {Command} {Args} in {WorkingDir}",
                    startInfo.FileName, startInfo.Arguments, startInfo.WorkingDirectory);

                // If we have a process runner available, use it to perform a quick pre-flight
                // check (e.g. `node --version`) so we can give a clearer diagnostic when Node
                // is not available on the PATH. We still start the long-running bot process
                // via Process.Start so we retain the ability to kill and inspect the child.
                if (_processRunner != null)
                {
                    try
                    {
                        var checkPsi = new ProcessStartInfo
                        {
                            FileName = "node",
                            Arguments = "--version",
                            RedirectStandardOutput = true,
                            RedirectStandardError = true,
                            UseShellExecute = false,
                            CreateNoWindow = true,
                            WorkingDirectory = botDirectory
                        };

                        using var _reg_check = _processRunner.RegisterTransientSensitive(new[] { _botApiKey ?? string.Empty });
                        var check = await _processRunner.RunAsync(checkPsi, 5000);
                        if (check.TimedOut)
                        {
                            _logger.LogWarning("Pre-flight node --version check timed out");
                        }
                        else if (check.ExitCode != 0)
                        {
                            _logger.LogWarning("Pre-flight node --version returned non-zero (ExitCode={Code})", check.ExitCode);
                        }
                        else
                        {
                            _logger.LogDebug("Node pre-flight check succeeded");
                        }
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                    {
                        _logger.LogDebug("node --version pre-flight check failed ({ExceptionType})", ex.GetType().Name);
                    }
                }

                lock (_processLock)
                {
                    // Start the long-running bot process via the process runner wrapper if available.
                    if (_processRunner != null)
                    {
                        using var _reg_start = _processRunner.RegisterTransientSensitive(new[] { _botApiKey ?? string.Empty });
                        _botProcess = _processRunner.StartProcess(startInfo);
                    }
                    else
                    {
                        // Fallback to directly starting the process when no runner is provided.
                        _botProcess = Process.Start(startInfo);
                    }

                    if (_botProcess != null)
                    {
                        try
                        {
                            _botProcess.EnableRaisingEvents = true;
                        }
                        catch (Exception caughtEx_1) when (caughtEx_1 is not OperationCanceledException && caughtEx_1 is not OutOfMemoryException && caughtEx_1 is not StackOverflowException)
                        {
                            System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
                        }

                        _botProcess.Exited += (sender, e) =>
                        {
                            try
                            {
                                if (sender is Process exitedProc)
                                {
                                    try
                                    {
                                        _logger.LogInformation("Discord bot process exited with code: {ExitCode}", exitedProc.ExitCode);
                                    }
                                    catch (Exception caughtEx_2) when (caughtEx_2 is not OperationCanceledException && caughtEx_2 is not OutOfMemoryException && caughtEx_2 is not StackOverflowException)
                                    {
                                        System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
                                    }
                                }
                            }
                            catch (Exception caughtEx_3) when (caughtEx_3 is not OperationCanceledException && caughtEx_3 is not OutOfMemoryException && caughtEx_3 is not StackOverflowException)
                            {
                                System.Diagnostics.Debug.WriteLine("Suppressed non-fatal exception in catch block.");
                            }

                            // Clear the process reference so it can be restarted
                            lock (_processLock)
                            {
                                _botProcess = null;
                            }
                        };

                        // Start async reading of output to prevent deadlocks
                        var localProc = _botProcess;
                        if (localProc?.StandardOutput != null)
                        {
                            _ = Task.Run(() => ReadOutputAsync(localProc));
                        }

                        if (localProc?.StandardError != null)
                        {
                            _ = Task.Run(() => ReadErrorAsync(localProc));
                        }
                    }
                }

                // Give the process a moment to start
                await Task.Delay(1000);

                return await IsBotRunningAsync();
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Failed to start Discord bot ({ExceptionType})", ex.GetType().Name);
                return false;
            }
        }

        private string GetListenarrUrl()
        {
            // Priority 1: LISTENARR_PUBLIC_URL environment variable (Docker deployments)
            var envUrl = Environment.GetEnvironmentVariable("LISTENARR_PUBLIC_URL");
            if (!string.IsNullOrWhiteSpace(envUrl))
            {
                _logger.LogInformation("Using LISTENARR_PUBLIC_URL from environment");
                return envUrl.TrimEnd('/');
            }

            // Priority 2: Construct from current HTTP request (when available)
            try
            {
                var requestContext = _requestContextAccessor.Current;
                if (requestContext != null)
                {
                    var scheme = requestContext.Scheme;
                    var host = requestContext.Host;

                    var url = $"{scheme}://{host}";
                    _logger.LogInformation("Constructed URL from request context");
                    return url;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning("Failed to construct URL from request context ({ExceptionType})", ex.GetType().Name);
            }

            // Priority 3: Use startup config
            try
            {
                var config = _startupConfigService.GetConfig();
                if (config != null)
                {
                    var protocol = (config.EnableSsl ?? false) ? "https" : "http";
                    var port = config.Port ?? 5000;
                    var urlBase = config.UrlBase?.TrimEnd('/') ?? "";

                    // In Docker, use host.docker.internal instead of localhost for better compatibility
                    var host = Environment.GetEnvironmentVariable("DOCKER_ENV") != null
                        ? "host.docker.internal"
                        : "localhost";

                    var url = $"{protocol}://{host}:{port}{urlBase}";
                    _logger.LogInformation("Constructed URL from startup config");
                    return url;
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogWarning("Failed to construct URL from startup config ({ExceptionType})", ex.GetType().Name);
            }

            // Priority 4: Final fallback - try host.docker.internal first in Docker, then localhost
            var fallbackHost = Environment.GetEnvironmentVariable("DOCKER_ENV") != null
                ? "host.docker.internal"
                : "localhost";

            var fallbackUrl = $"http://{fallbackHost}:5000";
            _logger.LogWarning("Using fallback URL: {Url}", fallbackUrl);
            return fallbackUrl;
        }

        public async Task<bool> StopBotAsync()
        {
            lock (_processLock)
            {
                if (_botProcess == null || _botProcess.HasExited)
                {
                    _logger.LogInformation("Bot is not running");
                    return true;
                }
            }

            try
            {
                Process? proc;
                lock (_processLock)
                {
                    proc = _botProcess;
                }

                if (proc == null)
                {
                    _logger.LogInformation("Bot is not running");
                    return true;
                }

                _logger.LogInformation("Stopping Discord bot process");
                try
                {
                    proc.Kill(true); // Kill entire process tree
                }
                catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
                {
                    _logger.LogWarning("Error killing bot process ({ExceptionType})", ex.GetType().Name);
                }

                // Wait up to 5 seconds for process exit
                try
                {
                    using var cts = new CancellationTokenSource(5000);
                    await proc.WaitForExitAsync(cts.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    _logger.LogWarning("Timed out waiting for Discord bot to exit after kill");
                }

                lock (_processLock)
                {
                    _botProcess = null;
                }

                return true;
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Failed to stop Discord bot ({ExceptionType})", ex.GetType().Name);
                return false;
            }
        }

        public Task<bool> IsBotRunningAsync()
        {
            lock (_processLock)
            {
                return Task.FromResult(_botProcess != null && !_botProcess.HasExited);
            }
        }

        public async Task<string?> GetBotStatusAsync()
        {
            var isRunning = await IsBotRunningAsync();
            if (!isRunning)
            {
                return "stopped";
            }

            lock (_processLock)
            {
                if (_botProcess != null)
                {
                    return $"running (PID: {_botProcess.Id})";
                }
            }

            return "unknown";
        }

        // Only exact, fixed messages emitted by the bot are safe to forward. In particular,
        // never accept prefixes or arbitrary structured fields from child-process output.
        private static readonly HashSet<string> SafeBotEvents = new(StringComparer.Ordinal)
        {
            "Starting Listenarr Discord bot (tools/discord-bot)",
            "Initialized cookie-aware fetch for antiforgery support",
            "Configured bot to use LISTENARR_API_KEY for backend requests",
            "Connecting to SignalR hub",
            "SignalR connection established",
            "SignalR connection closed",
            "SignalR connection reconnected",
            "Failed to start SignalR connection",
            "Received settings update via SignalR",
            "Discord client ready",
            "Discord bot enabled in settings but no token provided",
            "discordApplicationId not configured - skipping command registration",
            "Registering commands in configured guild",
            "Registering global commands",
            "Commands registered",
            "Failed to register commands",
            "Error fetching settings",
            "Failed to fetch bot avatar",
            "Failed to update bot appearance",
            "Bot appearance updated",
            "Bot avatar updated successfully",
            "Bot is missing Manage Messages permission in configured channel",
            "Bot has Manage Messages permission in configured channel",
            "Failed to verify channel permissions for bot",
            "Interaction handler failed",
            "Failed to parse search response; body omitted",
            "Search failed",
            "Library add API call successful",
            "Failed to submit request",
            "Failed to start bot",
            "Shutting down..."
        };

        private Task ReadOutputAsync(Process process) =>
            ReadBotStreamAsync(process.StandardOutput, LogLevel.Information, "stdout");

        private Task ReadErrorAsync(Process process) =>
            ReadBotStreamAsync(process.StandardError, LogLevel.Warning, "stderr");

        private async Task ReadBotStreamAsync(StreamReader reader, LogLevel level, string streamName)
        {
            try
            {
                long? lastOmittedLog = null;
                var omittedCount = 0;
                var omittedLevel = level == LogLevel.Information ? LogLevel.Debug : level;

                void ReportOmitted()
                {
                    _logger.Log(omittedLevel, "Discord bot emitted {Stream} (content omitted): Count={Count}", streamName, omittedCount);
                    omittedCount = 0;
                    lastOmittedLog = Stopwatch.GetTimestamp();
                }

                await DiscordBotOutputReader.ReadAsync(reader, line =>
                {
                    if (line != null && DiscordBotDiagnosticProtocol.TryLog(line, _logger)) return;
                    if (line != null && SafeBotEvents.Contains(line))
                    {
                        _logger.Log(level, "Discord bot: {Event}", line);
                        return;
                    }

                    if (omittedCount < int.MaxValue) omittedCount++;
                    if (!lastOmittedLog.HasValue || Stopwatch.GetElapsedTime(lastOmittedLog.Value) >= TimeSpan.FromSeconds(30))
                        ReportOmitted();
                });

                if (omittedCount > 0) ReportOmitted();
            }
            catch (Exception ex) when (ex is not OperationCanceledException && ex is not OutOfMemoryException && ex is not StackOverflowException)
            {
                _logger.LogError("Error reading bot {Stream} ({ExceptionType})", streamName, ex.GetType().Name);
            }
        }

    }
}
