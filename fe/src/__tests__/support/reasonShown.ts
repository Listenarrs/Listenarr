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
// The reason a DisabledReason wrapper shows as its tooltip (a text hidden from assistive technology, drawn
// at the page's level: the wrapper names it), or undefined when it shows none
export const tipOf = (wrapper: Element): HTMLElement | null => {
  const id = wrapper.getAttribute('data-tip-id')
  if (!id) return null
  // Inline when the test stubs the teleport
  return wrapper.querySelector<HTMLElement>(`[id="${id}"]`) ?? document.getElementById(id)
}

export const reasonShown = (wrap: { element: Element }): string | undefined =>
  tipOf(wrap.element)?.textContent ?? undefined
