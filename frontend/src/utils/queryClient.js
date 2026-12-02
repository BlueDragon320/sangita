import { QueryClient } from '@tanstack/react-query'

/**
 * Computes a short non-sensitive hash from an auth token for account-scoped query keys.
 * Never exposes or logs raw tokens.
 */
export function hashTokenScope(token) {
  if (!token) return 'anon'
  let hash = 5381
  for (let i = 0; i < token.length; i++) {
    hash = ((hash << 5) + hash + token.charCodeAt(i)) | 0
  }
  return `t${(hash >>> 0).toString(36)}`
}

/**
 * Builds an account-scoped TanStack Query key.
 */
export function scopedQueryKey(resource, username, token, extra = []) {
  return [resource, username || 'guest', hashTokenScope(token), ...extra]
}

/**
 * Creates a configured TanStack QueryClient for Sangita.
 */
export function createSangitaQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  })
}

export const appQueryClient = createSangitaQueryClient()
