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
using Listenarr.Application.Security.Outbound;
using Listenarr.Tests.Common;

namespace Listenarr.Tests.Features.Application.Security
{
    [Trait("Name", "SecurityRequestUtilsTests")]
    [Trait("Category", "Security")]
    public class SecurityRequestUtilsTests : BaseTests
    {
        [Theory]
        [InlineData("10.1.2.3")]
        [InlineData("127.0.0.1")]
        [InlineData("169.254.1.1")]
        [InlineData("172.16.0.1")]
        [InlineData("192.168.1.1")]
        [InlineData("::1")]
        [InlineData("fc00::1")]
        [InlineData("fe80::1")]
        [InlineData("::ffff:10.0.0.1")]
        public void IsPrivateOrLoopback_BlocksLoopbackAndPrivateAddresses(string address)
        {
            // Given
            var ip = IPAddress.Parse(address);

            // When
            var isPrivateOrLoopback = SecurityRequestUtils.IsPrivateOrLoopback(ip);

            // Then
            Assert.True(isPrivateOrLoopback);
        }

        [Theory]
        [InlineData("8.8.8.8")]
        [InlineData("93.184.216.34")]
        [InlineData("2606:4700:4700::1111")]
        public void IsPrivateOrLoopback_AllowsPublicAddresses(string address)
        {
            // Given
            var ip = IPAddress.Parse(address);

            // When
            var isPrivateOrLoopback = SecurityRequestUtils.IsPrivateOrLoopback(ip);

            // Then
            Assert.False(isPrivateOrLoopback);
        }

        [Theory]
        [InlineData("0.0.0.0")]
        [InlineData("100.64.0.1")]
        [InlineData("192.0.2.1")]
        [InlineData("198.18.0.1")]
        [InlineData("203.0.113.1")]
        [InlineData("224.0.0.1")]
        [InlineData("::")]
        [InlineData("2001:db8::1")]
        [InlineData("64:ff9b::a00:1")]
        [InlineData("64:ff9b:1::1")]
        [InlineData("64:ff9b:1:ffff:ffff:ffff:ffff:ffff")]
        [InlineData("2002:a00:1::1")]
        public void IsPrivateOrLoopback_DoesNotTrustOutboundOnlyBlockedAddresses(string address)
        {
            // Given
            var ip = IPAddress.Parse(address);

            // When
            var isPrivateOrLoopback = SecurityRequestUtils.IsPrivateOrLoopback(ip);
            var isBlockedOutbound = SecurityRequestUtils.IsBlockedOutboundAddress(ip);

            // Then
            Assert.False(isPrivateOrLoopback);
            Assert.True(isBlockedOutbound);
        }

        [Theory]
        [InlineData("0.0.0.0")]
        [InlineData("10.1.2.3")]
        [InlineData("100.64.0.1")]
        [InlineData("127.0.0.1")]
        [InlineData("169.254.1.1")]
        [InlineData("172.16.0.1")]
        [InlineData("192.0.0.1")]
        [InlineData("192.0.2.1")]
        [InlineData("192.88.99.1")]
        [InlineData("192.168.1.1")]
        [InlineData("198.18.0.1")]
        [InlineData("198.51.100.1")]
        [InlineData("203.0.113.1")]
        [InlineData("224.0.0.1")]
        [InlineData("240.0.0.1")]
        [InlineData("255.255.255.255")]
        [InlineData("::")]
        [InlineData("::1")]
        [InlineData("fc00::1")]
        [InlineData("fe80::1")]
        [InlineData("ff02::1")]
        [InlineData("2001:db8::1")]
        [InlineData("::ffff:10.0.0.1")]
        [InlineData("::ffff:100.64.0.1")]
        [InlineData("64:ff9b::a00:1")]
        [InlineData("64:ff9b:1::1")]
        [InlineData("2002:a00:1::1")]
        public void IsBlockedOutboundAddress_BlocksNonPublicAddresses(string address)
        {
            // Given
            var ip = IPAddress.Parse(address);

            // When
            var isBlockedOutbound = SecurityRequestUtils.IsBlockedOutboundAddress(ip);

            // Then
            Assert.True(isBlockedOutbound);
        }

        [Theory]
        [InlineData("8.8.8.8")]
        [InlineData("93.184.216.34")]
        [InlineData("2606:4700:4700::1111")]
        [InlineData("64:ff9b::808:808")]
        [InlineData("2002:808:808::1")]
        public void IsBlockedOutboundAddress_AllowsPublicAddresses(string address)
        {
            // Given
            var ip = IPAddress.Parse(address);

            // When
            var isBlockedOutbound = SecurityRequestUtils.IsBlockedOutboundAddress(ip);

            // Then
            Assert.False(isBlockedOutbound);
        }
    }
}
