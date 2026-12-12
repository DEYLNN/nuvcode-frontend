export interface SettingsData {
  rtk_enabled: string
  caveman_enabled: string
  ponytail_enabled: string
  gateway_timeout: number
  public_ip: string
  public_url: string
  port: number
  server_host: string
  api_key_header: string
  api_key_prefix: string
  database_url: string
  keys_count: number
  in_flight: number
}

export interface ProviderMeta {
  id: string
  name: string
  display_name: string
  total_keys: number
  active_keys: number
  locked_keys: number
  model_count: number
  type: string
  category?: string
  icon_name: string
  color: string
  oauth_flow: string | null
}

export interface ProviderDetail extends ProviderMeta {
  models: ModelInfo[]
  keys: KeyInfo[]
  capabilities: string[]
  base_url?: string
  validate_url?: string
  uncensored?: boolean
}

export interface ModelInfo {
  id: string
  name: string
  available: boolean
  blocked: boolean
  context_length?: number | null
}

export interface KeyInfo {
  id: string
  label: string
  masked: string
  key_type: string
  is_locked: boolean
  locked_reason: string
  locked_remaining: number
}

export interface ApiResponse<T> {
  ok: boolean
  data?: T
  error?: string
}

export interface LogEntry {
  id: string
  provider_id: string
  api_key_id: string
  key_label: string | null
  provider_key_label?: string | null
  model_id: string
  status: string
  status_code: number | null
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  latency_ms: number | null
  ttft_ms: number | null
  error_message: string | null
  request_body: string | null
  response_body: string | null
  created_at: string
}

export interface GatewayKey {
  id: string
  key_value: string
  label: string | null
  is_active: number
  created_at: string
}

export interface DatabaseInfo {
  url: string
  size_bytes: number
  size_mb: number
  tables: { name: string; rows: number; row_count: number }[]
  total_rows: number
  backup_count: number
}

export interface TestResult {
  ok: boolean
  response: string
  model: string
  latency_ms: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
  error: string | null
}

export interface RateLimit {
  name: string
  limit: number
  remaining: number
  used: number
  period_seconds: number | null
  reset_at: string | null
}

export interface OAuthKey {
  id: string
  provider_id: string
  label: string | null
}

export interface QuotaData {
  provider_id: string | null
  error: string | null
  expires_at: string | null
  last_refresh: string | null
  key_plan: string | null
  rate_limits: RateLimit[]
  reset_credits: { available_count: number; applicable_available_count: number }
}

export interface ExportResult {
  tables: Record<string, any[]>
  meta: { exported_at: string; version: string }
}

export interface ValidateModel {
  id: string
  name?: string
  owned_by?: string | null
  context_length?: number | null
}

export interface ValidateModelsResponse {
  ok: boolean
  error?: string
  models?: ValidateModel[]
  raw?: any
}

export interface AuthFile {
  id: string
  provider_id: string
  label: string
  key_type: string
  key_value: string
  key_preview: string
  email: string
  plan: string
  account_id: string
  has_refresh: boolean
  has_access: boolean
  expires_at: string
  is_active: boolean
  created_at: string
  last_error_status?: number | null
  last_error_message?: string | null
  last_error_model?: string | null
  last_error_at?: string | null
  is_problem?: boolean
  consecutive_error_count?: number
}

export interface CustomModelRow {
  id: string
  provider_id: string
  model_id: string
  display_name: string
  ctx: number
  vision: number
  tools: number
  created_at: string
}
