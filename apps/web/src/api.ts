import { ApiClient } from '@weftotum/ui-core'

/**
 * Token source. In cloud mode this is the Firebase ID token for the signed-in user; wiring Firebase
 * Web SDK here is the next step. Until then the API runs with the local identity and no token.
 */
let getToken: () => Promise<string | null> = async () => null
export function setTokenSource(fn: typeof getToken) { getToken = fn }

export const api = new ApiClient(import.meta.env.VITE_API_URL ?? '', () => getToken())
