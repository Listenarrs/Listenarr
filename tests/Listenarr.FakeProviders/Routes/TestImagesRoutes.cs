/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify it under the terms
 * of the GNU Affero General Public License as published by the Free Software Foundation,
 * either version 3 of the License, or (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY;
 * without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 * See the GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License along with
 * this program. If not, see <https://www.gnu.org/licenses/>.
 */

namespace Listenarr.FakeProviders.Routes;

/// <summary>
/// Hand-made image fixtures for tests that download real author and series images. Only
/// <c>https://93.184.216.34/listenarr-test-images/{file}</c> is answered; every other path on
/// that address stays a missing fixture (404), so the missing-image tests keep their placeholder.
/// Fixtures in <c>Fixtures/Images/</c>.
/// </summary>
internal sealed class TestImagesRoutes : ProviderRoutes
{
    private const string Host = "93.184.216.34";
    private const string PathPrefix = "listenarr-test-images";

    public override string Name => "Images";

    public override bool Handles(Uri requestUri) => HostIs(requestUri, Host);

    public override FixtureRoute? Resolve(Uri requestUri)
    {
        var segments = PathSegments(requestUri);
        if (segments.Length == 2 && segments[0].Equals(PathPrefix, StringComparison.OrdinalIgnoreCase))
        {
            return new FixtureRoute(segments[1]);
        }

        return null;
    }
}
