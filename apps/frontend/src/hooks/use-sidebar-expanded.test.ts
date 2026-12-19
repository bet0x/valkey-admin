import { describe, it, expect, beforeEach } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { SIDEBAR_EXPANDED_KEY, useSidebarExpanded } from "./use-sidebar-expanded"

describe("useSidebarExpanded", () => {
  beforeEach(() => localStorage.clear())

  it("is collapsed by default, keeps the choice in local storage, and restores it on load", () => {
    const first = renderHook(() => useSidebarExpanded())
    expect(first.result.current[0]).toBe(false)
    act(() => first.result.current[1](true))
    expect(first.result.current[0]).toBe(true)
    expect(localStorage.getItem(SIDEBAR_EXPANDED_KEY)).toBe("true")
    expect(renderHook(() => useSidebarExpanded()).result.current[0]).toBe(true)
    act(() => first.result.current[1](false))
    expect(renderHook(() => useSidebarExpanded()).result.current[0]).toBe(false)
  })
})
