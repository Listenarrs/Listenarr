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
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace Listenarr.Application.Security.Outbound;

public static class SecurityRequestUtils
{
    public static bool IsLoopback(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6)
        {
            ip = ip.MapToIPv4();
        }

        return IPAddress.IsLoopback(ip);
    }

    public static string HashSecretForLog(string? secret, string prefix = "sha256")
    {
        if (string.IsNullOrWhiteSpace(secret))
        {
            return $"{prefix}:empty";
        }

        try
        {
            using var sha = SHA256.Create();
            var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(secret));
            var hex = Convert.ToHexString(bytes);
            return $"{prefix}:{hex[..12]}";
        }
        catch (CryptographicException)
        {
            return $"{prefix}:error";
        }
    }

    /// <summary>
    /// Returns true when an inbound caller address is loopback or on a private network.
    /// </summary>
    public static bool IsPrivateOrLoopback(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6)
        {
            ip = ip.MapToIPv4();
        }

        if (IsLoopback(ip))
        {
            return true;
        }

        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 10) return true;
            if (b[0] == 127) return true;
            if (b[0] == 169 && b[1] == 254) return true;
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
            if (b[0] == 192 && b[1] == 168) return true;
            return false;
        }

        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal) return true;
            var b = ip.GetAddressBytes();
            if (b.Length > 0 && (b[0] & 0xFE) == 0xFC) return true; // fc00::/7
            return false;
        }

        return false;
    }

    /// <summary>
    /// Returns true when an outbound request target must be blocked as non-public.
    /// </summary>
    public static bool IsBlockedOutboundAddress(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6)
        {
            ip = ip.MapToIPv4();
        }

        if (IsPrivateOrLoopback(ip))
        {
            return true;
        }

        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            var b = ip.GetAddressBytes();
            if (b[0] == 0) return true; // 0.0.0.0/8 "this network"
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true; // 100.64.0.0/10 CGNAT
            if (b[0] == 192 && b[1] == 0 && (b[2] == 0 || b[2] == 2)) return true; // 192.0.0.0/24 and 192.0.2.0/24
            if (b[0] == 192 && b[1] == 88 && b[2] == 99) return true; // 192.88.99.0/24
            if (b[0] == 198 && (b[1] == 18 || b[1] == 19)) return true; // 198.18.0.0/15 benchmark
            if (b[0] == 198 && b[1] == 51 && b[2] == 100) return true; // 198.51.100.0/24 documentation
            if (b[0] == 203 && b[1] == 0 && b[2] == 113) return true; // 203.0.113.0/24 documentation
            if (b[0] >= 224) return true; // multicast 224.0.0.0/4, reserved 240.0.0.0/4, broadcast
            return false;
        }

        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6Multicast) return true;
            var b = ip.GetAddressBytes();
            if (b.Length != 16)
            {
                return false;
            }

            var firstTwelveBytesZero = true;
            for (var i = 0; i < 12; i++)
            {
                if (b[i] != 0)
                {
                    firstTwelveBytesZero = false;
                    break;
                }
            }

            if (firstTwelveBytesZero) return true; // ::, ::1, and deprecated IPv4-compatible ::/96
            if (b[0] == 0x20 && b[1] == 0x01 && b[2] == 0x0D && b[3] == 0xB8) return true; // 2001:db8::/32 documentation

            if (b[0] == 0x00 && b[1] == 0x64 && b[2] == 0xFF && b[3] == 0x9B)
            {
                if (b[4] == 0x00 && b[5] == 0x01) return true; // 64:ff9b:1::/48 local-use NAT64

                if (b[4] == 0 && b[5] == 0 && b[6] == 0 && b[7] == 0
                    && b[8] == 0 && b[9] == 0 && b[10] == 0 && b[11] == 0)
                {
                    // 64:ff9b::/96 NAT64 well-known prefix embeds an IPv4 address.
                    return IsBlockedOutboundAddress(new IPAddress([b[12], b[13], b[14], b[15]]));
                }
            }

            if (b[0] == 0x20 && b[1] == 0x02)
            {
                // 2002::/16 6to4 embeds an IPv4 address.
                return IsBlockedOutboundAddress(new IPAddress([b[2], b[3], b[4], b[5]]));
            }

            return false;
        }

        return false;
    }
}
