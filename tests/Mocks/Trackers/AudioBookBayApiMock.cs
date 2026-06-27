using System.Net;
using Listenarr.Infrastructure.Search.Providers.AudioBookBay;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Mocks.Trackers;

internal sealed class AudioBookBayApiMock : BaseApiMock
{
    public const string Hash = "0123456789abcdef0123456789abcdef01234567";
    public const string Mirror = "https://mirror.example.test";

    public void Register(IServiceCollection services) =>
        services.AddHttpClient(nameof(AudioBookBaySearchProvider)).ConfigurePrimaryHttpMessageHandler(() => this);

    public static Indexer CreateIndexer(string url = Mirror) =>
        new IndexerBuilder().WithName("Test mirror").WithImplementation("AudioBookBay")
            .WithType("Torrent").WithUrl(url).Build();

    public static string Post(string href = "/detail") =>
        $"<div class='post'><div class='postTitle'><h2><a href='{href}'>Fixture book</a></h2></div></div>";

    public static string Details(string hash = Hash, string rows = "") =>
        $"<table><tr><td>Info Hash:</td><td>{hash}</td></tr>{rows}</table>";

    public sealed class SearchClock : TimeProvider
    {
        private Action? _expire;
        public List<TimeSpan> Deadlines { get; } = [];

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Deadlines.Add(dueTime);
            _expire = () => callback(state);
            return Mock.Of<ITimer>();
        }

        public void Expire()
        {
            Assert.NotNull(_expire);
            _expire();
        }
    }

    public void AddPage(string pattern, string html) =>
        AddRoute(pattern, (_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(html)
        }), HttpMethod.Get);

    public void AddRedirect(string pattern, string location) =>
        AddRoute(pattern, (_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.Found)
        {
            Headers = { Location = new Uri(location, UriKind.RelativeOrAbsolute) }
        }), HttpMethod.Get);
}
