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
// A random version 4 UUID. crypto.randomUUID is only offered over HTTPS or on localhost, and
// Listenarr is often opened over plain HTTP on the LAN: getRandomValues is offered everywhere.
const UUID_BYTES = 16
// The version (4: random) sits in the high nibble of byte 6
const VERSION_BYTE = 6
const VERSION_KEEP_MASK = 0x0f
const VERSION_4 = 0x40
// The variant (RFC 4122: binary 10) sits in the top bits of byte 8
const VARIANT_BYTE = 8
const VARIANT_KEEP_MASK = 0x3f
const VARIANT_RFC4122 = 0x80
const HEX_RADIX = 16
const HEX_DIGITS_PER_BYTE = 2
// Where the dashes go, in hex digits: 8-4-4-4-12
const GROUP_ENDS = [8, 12, 16, 20]

export function randomUuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(UUID_BYTES))
  bytes[VERSION_BYTE] = (bytes[VERSION_BYTE]! & VERSION_KEEP_MASK) | VERSION_4
  bytes[VARIANT_BYTE] = (bytes[VARIANT_BYTE]! & VARIANT_KEEP_MASK) | VARIANT_RFC4122
  const hex = Array.from(bytes, (byte) =>
    byte.toString(HEX_RADIX).padStart(HEX_DIGITS_PER_BYTE, '0'),
  ).join('')
  const groups = [0, ...GROUP_ENDS].map((start, index) => hex.slice(start, GROUP_ENDS[index]))
  return groups.join('-')
}
