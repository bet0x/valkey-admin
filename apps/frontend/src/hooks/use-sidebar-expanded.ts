import { useState } from "react"

export const SIDEBAR_EXPANDED_KEY = "valkey-admin.sidebar.expanded"

const readExpanded = () => {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(SIDEBAR_EXPANDED_KEY) === "true"
  } catch {
    return false
  }
}

/** Whether the sidebar is expanded: kept in local storage, so a reload keeps the choice of the user. Collapsed by default. */
export function useSidebarExpanded(): [boolean, (expanded: boolean) => void] {
  const [expanded, setExpanded] = useState(readExpanded)
  const choose = (next: boolean) => {
    setExpanded(next)
    try {
      localStorage.setItem(SIDEBAR_EXPANDED_KEY, String(next))
    } catch (error) {
      console.error("Cannot save the sidebar state:", error)
    }
  }
  return [expanded, choose]
}
