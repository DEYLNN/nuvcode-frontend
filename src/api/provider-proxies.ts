import { fetcher } from './client'

export type ProxyMode = 'off' | 'random' | 'ordered' | 'custom'

export interface ProviderProxySettings {
  provider_id: string
  mode: ProxyMode
  proxies: string[]
}

export const getProviderProxySettings = (providerId: string) =>
  fetcher<ProviderProxySettings>(`/provider-proxies/${providerId}`)

export const saveProviderProxySettings = (
  providerId: string,
  data: { mode: ProxyMode; proxies: string[] },
) =>
  fetcher<ProviderProxySettings>(`/provider-proxies/${providerId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  })
