import { firebaseConfigFrom, initWebAuth } from '@weftotum/ui-web'

export const api = initWebAuth(firebaseConfigFrom(import.meta.env), import.meta.env.VITE_API_URL ?? '')
