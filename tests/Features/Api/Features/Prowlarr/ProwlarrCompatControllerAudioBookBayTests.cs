using System.Text.Json;
using Listenarr.Tests.Builders;
using Listenarr.Tests.Common;
using Microsoft.AspNetCore.Mvc;

namespace Listenarr.Tests.Features.Api.Features.Prowlarr;

[Trait("Name", "ProwlarrCompatControllerAudioBookBayTests")]
[Trait("Category", "Prowlarr")]
public sealed class ProwlarrCompatControllerAudioBookBayTests : BaseTests
{
    [Theory]
    [InlineData("put")]
    [InlineData("put-new")]
    [InlineData("single")]
    [InlineData("type")]
    [InlineData("bulk")]
    public async Task Write_RejectsNativeMirrorBeforeChangingAnyIndexer(string route)
    {
        // Given
        var controller = ActivatorUtilities.CreateInstance<ProwlarrCompatController>(
            _provider, Mock.Of<IHubBroadcaster>(), Mock.Of<IToastService>(), Mock.Of<IApplicationVersionService>());
        var existing = await _indexerRepository.AddAsync(new IndexerBuilder()
            .WithName("Original").WithImplementation("Newznab").WithType("Usenet")
            .WithUrl("https://original.example.test").Build());
        var mirror = new { implementation = "  aUdIoBookBay  ", baseUrl = "https://mirror.example.test/books/" };
        var supported = new { implementation = "Torznab", baseUrl = "https://second.example.test" };

        // When
        var response = route switch
        {
            "put" => await controller.PutIndexer(existing.Id, JsonSerializer.SerializeToElement(mirror)),
            "put-new" => await controller.PutIndexer(existing.Id + 1, JsonSerializer.SerializeToElement(mirror)),
            "single" => await controller.PostIndexer(JsonSerializer.SerializeToElement(mirror)),
            "type" => await controller.PostIndexers(JsonSerializer.SerializeToElement(
                new { type = "AudioBookBay", mirror.baseUrl })),
            _ => await controller.PostIndexers(JsonSerializer.SerializeToElement(new[] { supported, mirror }))
        };

        // Then
        var failure = Assert.IsType<BadRequestObjectResult>(response);
        Assert.Contains("AudioBookBay", JsonSerializer.SerializeToElement(failure.Value).GetProperty("message").GetString());
        var saved = Assert.Single(await _indexerRepository.GetAllAsync());
        Assert.Equal("Newznab", saved.Implementation);
        Assert.Equal("Usenet", saved.Type);
        Assert.Equal("https://original.example.test", saved.Url);
    }
}
