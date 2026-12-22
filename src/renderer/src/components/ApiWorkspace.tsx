import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Braces,
  Clock3,
  Code2,
  Copy,
  Download,
  FileCode,
  History,
  KeyRound,
  Play,
  Plus,
  Save,
  Search,
  Send,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X
} from 'lucide-react'
import type { ApiResponseOutput } from '../../../preload/index'
import {
  parseApiImport,
  curlToAxios,
  axiosToCurl,
  curlToFetch,
  type ParsedCurl
} from '../utils/curl-converter'

interface SavedRequest {
  id: string
  name: string
  method: string
  url: string
  headers: string
  body: string
}

interface HistoryItem {
  id: string
  method: string
  url: string
  status: number
  durationMs: number
  at: number
}

interface EnvVarItem {
  id: string
  key: string
  value: string
  enabled: boolean
}

interface QueryParamRow {
  id: string
  key: string
  value: string
}

const savedKey = 'nexus-api-saved-v1'
const historyKey = 'nexus-api-history-v1'
const envVarsKey = 'nexus-api-env-v1'
const privateHeader = /^(authorization|cookie|proxy-authorization|x-api-key)\s*:/i

function safeHistoryUrl(value: string): string {
  try {
    const parsed = new URL(value)
    // Query strings and fragments can contain secrets under arbitrary names.
    // History keeps the endpoint only; saved templates are a separate explicit action.
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString()
  } catch {
    return value
  }
}

function normalizeRequestUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

function interpolateVariables(input: string, envVars: EnvVarItem[]): string {
  if (!input || !input.includes('{{')) return input
  const map = new Map<string, string>()
  for (const item of envVars) {
    const k = item.key.trim()
    if (item.enabled && k) map.set(k, item.value)
  }
  return input.replace(/\{\{([A-Za-z0-9_.-]+)\}\}/g, (match, key: string) =>
    map.has(key) ? (map.get(key) as string) : match
  )
}

function parseQueryRowsFromUrl(rawUrl: string): QueryParamRow[] {
  try {
    const normalized = normalizeRequestUrl(rawUrl)
    if (!normalized) return []
    const parsed = new URL(normalized)
    return Array.from(parsed.searchParams.entries()).map(([key, value], index) => ({
      id: `qp-${index}-${key}`,
      key,
      value
    }))
  } catch {
    return []
  }
}

function buildUrlWithQueryRows(rawUrl: string, rows: QueryParamRow[]): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return rawUrl
  const hadScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
  try {
    const parsed = new URL(hadScheme ? trimmed : `http://${trimmed}`)
    parsed.search = ''
    for (const row of rows) {
      if (row.key.trim()) {
        parsed.searchParams.append(row.key.trim(), row.value)
      }
    }
    const next = parsed.toString()
    return hadScheme ? next : next.replace(/^http:\/\//, '')
  } catch {
    return rawUrl
  }
}

function appendMissingHeader(existing: string, name: string, value: string): string {
  const lines = existing
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  const lowerTarget = name.toLowerCase()
  const exists = lines.some((l) => {
    const colon = l.indexOf(':')
    return colon > 0 && l.slice(0, colon).trim().toLowerCase() === lowerTarget
  })
  if (exists) return existing
  return [...lines, `${name}: ${value}`].join('\n')
}

function readArray<T>(key: string): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

function parseHeaders(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  let currentKey = ''
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trimEnd()
    if (!line.trim() || line.trimStart().startsWith('#')) continue

    // Handle multiline header continuation (lines starting with space/tab)
    if (/^\s+/.test(rawLine) && currentKey) {
      result[currentKey] = `${result[currentKey]} ${line.trim()}`
      continue
    }

    const colon = line.indexOf(':')
    if (colon > 0) {
      const name = line.slice(0, colon).trim()
      const value = line.slice(colon + 1).trim()
      if (name) {
        currentKey = name
        result[name] = value
      }
    } else if (currentKey) {
      result[currentKey] = `${result[currentKey]}; ${line.trim()}`
    }
  }
  return result
}

function prettyBody(body: string, contentType = '', forceRaw = false): string {
  if (forceRaw) return body
  if (!/json/i.test(contentType) && !['{', '['].includes(body.trimStart()[0])) return body
  // Avoid synchronous UI freeze on multi-MB JSON payloads unless user requests formatting
  if (body.length > 512_000) return body
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

function getStatusColor(status: number): string {
  if (status >= 200 && status < 300) return '#4caf50'
  if (status >= 300 && status < 400) return '#38bdf8'
  if (status >= 400 && status < 500) return '#ff9800'
  return '#f44336'
}

interface ApiWorkspaceProps {
  onRunInTerminal?: (command: string) => void
}

export default function ApiWorkspace({ onRunInTerminal }: ApiWorkspaceProps = {}): JSX.Element {
  const [method, setMethod] = useState('GET')
  const [url, setUrl] = useState('')
  const [headers, setHeaders] = useState('')
  const [body, setBody] = useState('')
  const [saved, setSaved] = useState<SavedRequest[]>([])
  const [loadedSavedId, setLoadedSavedId] = useState<string | null>(null)
  const [savedFilter, setSavedFilter] = useState('')
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [envVars, setEnvVars] = useState<EnvVarItem[]>([])
  const [ready, setReady] = useState(false)
  const [showParamsPanel, setShowParamsPanel] = useState(false)
  const [showEnvPanel, setShowEnvPanel] = useState(false)
  const [timeoutMs, setTimeoutMs] = useState<number>(30_000)
  const [followRedirects, setFollowRedirects] = useState(true)
  const [response, setResponse] = useState<ApiResponseOutput | null>(null)
  const [responseTab, setResponseTab] = useState<'body' | 'headers' | 'axios' | 'curl' | 'fetch'>(
    'body'
  )
  const [rawView, setRawView] = useState(false)
  const [responseSearch, setResponseSearch] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const activeRequestRef = useRef<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showImportModal, setShowImportModal] = useState(false)
  const [importCurlText, setImportCurlText] = useState('')

  const queryRows = useMemo(() => parseQueryRowsFromUrl(url), [url])

  const store = (patch: Parameters<typeof window.api.updateUserAppData>[0]): void => {
    void window.api
      .updateUserAppData(patch)
      .catch(() => setError('Could not save on this device.'))
  }

  const persistEnvVars = (next: EnvVarItem[]): void => {
    setEnvVars(next)
    store({ apiEnv: next })
  }

  const getInterpolatedRequest = (): {
    resolvedUrl: string
    resolvedHeaders: Record<string, string>
    resolvedBody: string
  } => {
    const resolvedUrl = normalizeRequestUrl(interpolateVariables(url, envVars))
    const interpolatedHeadersText = interpolateVariables(headers, envVars)
    let resolvedHeaders: Record<string, string> = {}
    try {
      resolvedHeaders = parseHeaders(interpolatedHeadersText)
    } catch {
      resolvedHeaders = {}
    }
    const resolvedBody = interpolateVariables(body, envVars)
    return { resolvedUrl, resolvedHeaders, resolvedBody }
  }

  const getParsedCurlCurrent = (): ParsedCurl => {
    const { resolvedUrl, resolvedHeaders, resolvedBody } = getInterpolatedRequest()
    return {
      method,
      url: resolvedUrl || url.trim(),
      headers: resolvedHeaders,
      body: resolvedBody
    }
  }

  const cancelActiveRequest = (): void => {
    if (!activeRequestRef.current) return
    window.api.cancelApiRequest(activeRequestRef.current)
    activeRequestRef.current = null
    setActiveId(null)
    setError('Request canceled by user.')
  }

  const copyAsCurl = async (): Promise<void> => {
    setError('')
    const { resolvedUrl, resolvedHeaders, resolvedBody } = getInterpolatedRequest()
    if (!resolvedUrl) {
      setError('Enter a URL first to generate a cURL command.')
      return
    }
    const curl = axiosToCurl({
      method,
      url: resolvedUrl,
      headers: resolvedHeaders,
      body: resolvedBody
    })
    try {
      await window.api.writeClipboardText(curl)
      setNotice('cURL command copied to clipboard.')
    } catch {
      setError('Failed to copy cURL command.')
    }
  }

  const copyAsAxios = async (): Promise<void> => {
    setError('')
    const parsed = getParsedCurlCurrent()
    if (!parsed.url) {
      setError('Enter a URL first to generate Axios code.')
      return
    }
    const snippet = curlToAxios(parsed)
    try {
      await window.api.writeClipboardText(snippet)
      setNotice('Axios snippet copied to clipboard.')
    } catch {
      setError('Failed to copy Axios snippet.')
    }
  }

  const handleImportCurl = (runAfterImport = false): void => {
    if (!importCurlText.trim()) {
      setError('Please paste a cURL command or Axios/fetch snippet.')
      return
    }
    try {
      const parsed = parseApiImport(importCurlText.trim())
      if (!parsed.url) {
        throw new Error('Could not detect a valid URL in the pasted snippet.')
      }
      setMethod(parsed.method || 'GET')
      setUrl(parsed.url)
      const headerStr = Object.entries(parsed.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\n')
      setHeaders(headerStr)
      setBody(parsed.body || '')
      setLoadedSavedId(null)
      setShowImportModal(false)
      setImportCurlText('')
      setNotice('Request parsed and loaded into API Studio.')
      if (runAfterImport) {
        setTimeout(() => void send(parsed.url, parsed.method, parsed.headers, parsed.body), 100)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse request snippet.')
    }
  }

  useEffect(() => {
    let active = true
    window.api
      .getUserAppData()
      .then(async (data) => {
        const legacy = {
          apiSaved: readArray<SavedRequest>(savedKey),
          apiHistory: readArray<HistoryItem>(historyKey),
          apiEnv: readArray<EnvVarItem>(envVarsKey)
        }
        const next = {
          apiSaved: legacy.apiSaved.length ? legacy.apiSaved : (data.apiSaved ?? []),
          apiHistory: legacy.apiHistory.length ? legacy.apiHistory : (data.apiHistory ?? []),
          apiEnv: legacy.apiEnv.length ? legacy.apiEnv : (data.apiEnv ?? [])
        }
        if (data.apiLocked) {
          if (active) setError('Saved API data is locked by the system keychain. Changes are not saved.')
        } else {
          await window.api.updateUserAppData(next)
          for (const key of [savedKey, historyKey, envVarsKey]) localStorage.removeItem(key)
        }
        if (!active) return
        setSaved(next.apiSaved)
        setHistory(next.apiHistory)
        setEnvVars(next.apiEnv)
        setReady(true)
      })
      .catch(() => {
        if (!active) return
        setError('Could not load saved API data.')
        setReady(true)
      })

    return () => {
      active = false
      if (activeRequestRef.current) window.api.cancelApiRequest(activeRequestRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const send = async (
    overrideUrl?: string,
    overrideMethod?: string,
    overrideHeaders?: Record<string, string>,
    overrideBody?: string
  ): Promise<void> => {
    if (activeRequestRef.current) return
    setError('')
    setNotice('')
    setResponse(null)
    setRawView(false)
    let requestId = ''
    try {
      const rawUrlInput = overrideUrl !== undefined ? overrideUrl : url
      const targetUrl = normalizeRequestUrl(interpolateVariables(rawUrlInput, envVars))
      const targetMethod = (overrideMethod !== undefined ? overrideMethod : method).toUpperCase()
      const rawBody =
        overrideBody !== undefined ? overrideBody : interpolateVariables(body, envVars)
      const targetBody = targetMethod === 'GET' || targetMethod === 'HEAD' ? '' : rawBody
      const parsed = new URL(targetUrl)
      if (!['http:', 'https:'].includes(parsed.protocol))
        throw new Error('Use an HTTP or HTTPS URL.')
      const parsedHeaders = {
        ...(overrideHeaders || parseHeaders(interpolateVariables(headers, envVars)))
      }
      if (
        targetBody.trim() &&
        /application\/json/i.test(
          parsedHeaders['Content-Type'] || parsedHeaders['content-type'] || ''
        )
      ) {
        try {
          JSON.parse(targetBody)
        } catch {
          throw new Error('The JSON request body is invalid.')
        }
      } else if (
        targetBody.trim() &&
        !parsedHeaders['Content-Type'] &&
        !parsedHeaders['content-type']
      ) {
        // Auto-detect JSON and inject header
        const trimmed = targetBody.trim()
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            JSON.parse(trimmed)
            parsedHeaders['Content-Type'] = 'application/json'
          } catch {
            // ignore
          }
        }
      }
      requestId = crypto.randomUUID()
      activeRequestRef.current = requestId
      setActiveId(requestId)
      const result = await window.api.sendApiRequest({
        id: requestId,
        method: targetMethod,
        url: parsed.toString(),
        headers: parsedHeaders,
        body: targetBody,
        timeoutMs,
        followRedirects
      })
      setResponse(result)
      setResponseTab('body')
      const nextItem: HistoryItem = {
        id: crypto.randomUUID(),
        method: targetMethod,
        url: safeHistoryUrl(parsed.toString()),
        status: result.status,
        durationMs: result.durationMs,
        at: Date.now()
      }
      setHistory((prev) => {
        const next = [nextItem, ...prev].slice(0, 30)
        store({ apiHistory: next })
        return next
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Request failed.')
    } finally {
      activeRequestRef.current = null
      setActiveId(null)
    }
  }

  const saveRequest = (asNew = false): void => {
    setError('')
    const normalizedUrl = normalizeRequestUrl(url)
    if (!normalizedUrl) {
      setError('Enter a URL before saving.')
      return
    }
    const name = (() => {
      try {
        const parsed = new URL(interpolateVariables(normalizedUrl, envVars))
        const pathTail = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : ''
        return `${parsed.hostname}${pathTail}`.slice(0, 64)
      } catch {
        return normalizedUrl.slice(0, 64) || 'Untitled request'
      }
    })()
    const safeHeaders = headers
      .split('\n')
      .filter((line) => !privateHeader.test(line.trim()))
      .join('\n')

    const existingIdx =
      !asNew && loadedSavedId ? saved.findIndex((item) => item.id === loadedSavedId) : -1
    const targetId = existingIdx >= 0 ? saved[existingIdx].id : crypto.randomUUID()
    const entry: SavedRequest = {
      id: targetId,
      name,
      method,
      url: url.trim(),
      headers: safeHeaders,
      body
    }
    const next =
      existingIdx >= 0
        ? [entry, ...saved.filter((item) => item.id !== targetId)].slice(0, 40)
        : [entry, ...saved].slice(0, 40)
    setSaved(next)
    setLoadedSavedId(targetId)
    store({ apiSaved: next })
    setNotice(
      existingIdx >= 0
        ? 'Saved request updated. Authorization headers were omitted.'
        : 'Request saved locally. Authorization headers were omitted.'
    )
  }

  const removeSaved = (id: string): void => {
    const next = saved.filter((item) => item.id !== id)
    setSaved(next)
    if (loadedSavedId === id) setLoadedSavedId(null)
    store({ apiSaved: next })
    setNotice('Saved request removed.')
  }

  const clearHistory = (): void => {
    setHistory([])
    store({ apiHistory: [] })
    setNotice('Request history cleared.')
  }

  const loadSaved = (item: SavedRequest): void => {
    setMethod(item.method)
    setUrl(item.url)
    setHeaders(item.headers)
    setBody(item.body)
    setLoadedSavedId(item.id)
    setResponse(null)
    setError('')
    setNotice(`Loaded ${item.name}.`)
  }

  const formatJsonBody = (): void => {
    if (!body.trim()) return
    try {
      setBody(JSON.stringify(JSON.parse(body), null, 2))
      setError('')
      setNotice('Request body formatted as JSON.')
    } catch {
      setError('Cannot format: body is not valid JSON.')
    }
  }

  const filteredSaved = useMemo(() => {
    const q = savedFilter.trim().toLowerCase()
    if (!q) return saved
    return saved.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.method.toLowerCase().includes(q)
    )
  }, [saved, savedFilter])

  const contentType = response?.headers['content-type'] || ''
  let responseText = ''
  if (responseTab === 'headers') {
    responseText = Object.entries(response?.headers || {})
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n')
  } else if (responseTab === 'axios') {
    responseText = curlToAxios(getParsedCurlCurrent())
  } else if (responseTab === 'curl') {
    const { resolvedUrl, resolvedHeaders, resolvedBody } = getInterpolatedRequest()
    responseText = axiosToCurl({
      method,
      url: resolvedUrl || url.trim(),
      headers: resolvedHeaders,
      body: resolvedBody
    })
  } else if (responseTab === 'fetch') {
    responseText = curlToFetch(getParsedCurlCurrent())
  } else {
    responseText = prettyBody(response?.body || '', contentType, rawView)
  }

  const searchMatches = useMemo(() => {
    const q = responseSearch.trim().toLowerCase()
    if (!q || !responseText) return null
    const lines = responseText.split('\n')
    const matched = lines.filter((line) => line.toLowerCase().includes(q))
    return { count: matched.length, text: matched.join('\n') }
  }, [responseSearch, responseText])

  const displayedResponseText = searchMatches ? searchMatches.text : responseText

  const downloadResponse = (): void => {
    if (!response) return
    const ext = /json/i.test(contentType) ? 'json' : /html/i.test(contentType) ? 'html' : 'txt'
    const blob = new Blob([responseText], { type: 'text/plain;charset=utf-8' })
    const objUrl = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = objUrl
    a.download = `nexus-response-${response.status}.${ext}`
    a.click()
    URL.revokeObjectURL(objUrl)
  }

  const activeEnvCount = envVars.filter((v) => v.enabled && v.key.trim()).length

  return (
    <main className="studio-workspace api-workspace">
      <div className="studio-page-heading">
        <div>
          <span className="section-overline">DEVELOPER TOOLS · HTTP WORKBENCH</span>
          <h1>API Studio</h1>
          <p>Send requests to local or remote endpoints and inspect every response inside Nexus.</p>
        </div>
        <span className="studio-page-pill">
          <Braces size={15} /> HTTP client
        </span>
      </div>
      <div className="api-layout" inert={!ready}>
        <aside className="studio-sidepanel" aria-label="Saved API requests and history">
          <div className="studio-side-heading">
            <Save size={16} />
            <strong>Saved requests</strong>
            <span>{saved.length}</span>
          </div>
          {saved.length > 2 && (
            <div style={{ padding: '0 6px 8px' }}>
              <input
                type="text"
                value={savedFilter}
                onChange={(e) => setSavedFilter(e.target.value)}
                placeholder="Filter saved requests..."
                aria-label="Filter saved requests"
                style={{
                  width: '100%',
                  padding: '5px 8px',
                  fontSize: '11.5px',
                  boxSizing: 'border-box'
                }}
              />
            </div>
          )}
          {saved.length === 0 && (
            <p className="studio-muted">
              Save a request to reuse its URL, method, headers, and body.
            </p>
          )}
          {filteredSaved.map((item) => (
            <div
              className="api-saved-row"
              key={item.id}
              style={
                loadedSavedId === item.id
                  ? { outline: '1px solid rgba(117, 157, 255, 0.45)', borderRadius: '8px' }
                  : undefined
              }
            >
              <button type="button" onClick={() => loadSaved(item)}>
                <b>{item.method}</b>
                <span>{item.name}</span>
                <small>{item.url}</small>
              </button>
              <button
                type="button"
                aria-label={`Remove ${item.name}`}
                title="Remove saved request"
                onClick={() => removeSaved(item.id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <div className="studio-side-heading">
            <History size={16} />
            <strong>Recent runs</strong>
            <span>{history.length}</span>
            {history.length > 0 && (
              <button type="button" className="api-clear-history" onClick={clearHistory}>
                Clear
              </button>
            )}
          </div>
          {history.length === 0 && (
            <p className="studio-muted">
              Your last 30 requests will appear here. Query strings, headers, and bodies are not
              kept.
            </p>
          )}
          {history.map((item) => (
            <button
              className="api-history-row"
              type="button"
              key={item.id}
              onClick={() => {
                setMethod(item.method)
                setUrl(item.url)
                setLoadedSavedId(null)
                setNotice('Loaded endpoint from history. Query parameters were not saved.')
              }}
            >
              <b>{item.method}</b>
              <span>{item.url}</span>
              <small style={{ color: getStatusColor(item.status), fontWeight: 600 }}>
                {item.status}
              </small>
            </button>
          ))}
        </aside>
        <div className="api-main">
          <section className="studio-card" aria-labelledby="api-request-heading">
            <div className="studio-card-heading">
              <div>
                <span className="studio-step">01</span>
                <h2 id="api-request-heading">Request</h2>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="studio-secondary"
                  onClick={() => setShowParamsPanel((v) => !v)}
                  style={
                    showParamsPanel
                      ? { borderColor: 'rgba(117, 157, 255, 0.5)', color: '#a5b4fc' }
                      : undefined
                  }
                  title="Edit URL query parameters"
                >
                  <SlidersHorizontal size={14} /> Params ({queryRows.length})
                </button>
                <button
                  type="button"
                  className="studio-secondary"
                  onClick={() => setShowEnvPanel((v) => !v)}
                  style={
                    showEnvPanel || activeEnvCount > 0
                      ? { borderColor: 'rgba(74, 222, 128, 0.45)', color: '#86efac' }
                      : undefined
                  }
                  title="Manage {{VARIABLE}} placeholders for URLs, headers, and bodies"
                >
                  <KeyRound size={14} /> Env ({activeEnvCount})
                </button>
                <button
                  type="button"
                  className="studio-secondary"
                  onClick={() => setShowImportModal(true)}
                  style={{
                    backgroundColor: 'rgba(99, 102, 241, 0.15)',
                    borderColor: 'rgba(99, 102, 241, 0.35)',
                    color: '#a5b4fc'
                  }}
                  title="Import a cURL command or Axios/fetch snippet"
                >
                  <FileCode size={15} /> Import cURL / Axios
                </button>
                <button
                  type="button"
                  className="studio-secondary"
                  onClick={() => void copyAsAxios()}
                  title="Copy request as modern Axios TypeScript code"
                >
                  <Code2 size={15} /> Copy Axios
                </button>
                <button
                  type="button"
                  className="studio-secondary"
                  onClick={() => void copyAsCurl()}
                  title="Copy request as formatted cURL command"
                >
                  <Copy size={15} /> Copy cURL
                </button>
                {onRunInTerminal && (
                  <button
                    type="button"
                    className="studio-secondary"
                    onClick={() => {
                      const { resolvedUrl, resolvedHeaders, resolvedBody } = getInterpolatedRequest()
                      if (!resolvedUrl) {
                        setError('Enter a URL first to run cURL in a terminal.')
                        return
                      }
                      const curl = axiosToCurl({
                        method,
                        url: resolvedUrl,
                        headers: resolvedHeaders,
                        body: resolvedBody
                      })
                      onRunInTerminal(curl)
                    }}
                    title="Execute request directly in a Terminal pane using system cURL"
                    style={{
                      backgroundColor: 'rgba(56, 189, 248, 0.12)',
                      borderColor: 'rgba(56, 189, 248, 0.35)',
                      color: '#38bdf8'
                    }}
                  >
                    <Terminal size={15} /> Run in Terminal
                  </button>
                )}
                <button type="button" className="studio-secondary" onClick={() => saveRequest(false)}>
                  <Save size={15} /> {loadedSavedId ? 'Update' : 'Save'}
                </button>
                {loadedSavedId && (
                  <button
                    type="button"
                    className="studio-secondary"
                    onClick={() => saveRequest(true)}
                    title="Save as a separate request entry"
                  >
                    <Plus size={14} /> Save New
                  </button>
                )}
              </div>
            </div>
            <div className="api-request-line">
              <label className="sr-only" htmlFor="api-method">
                Method
              </label>
              <select
                id="api-method"
                value={method}
                onChange={(event) => setMethod(event.target.value)}
              >
                {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
              <label className="sr-only" htmlFor="api-url">
                Request URL
              </label>
              <input
                id="api-url"
                type="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="http://localhost:3000/api/projects or {{BASE_URL}}/projects"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void send()
                }}
                spellCheck={false}
              />
              {activeId ? (
                <button
                  type="button"
                  style={{
                    backgroundColor: '#dc2626',
                    color: '#fff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '8px 16px',
                    fontSize: '13px',
                    fontWeight: 500,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                  onClick={cancelActiveRequest}
                  title="Abort in-flight request"
                >
                  <X size={16} />
                  Cancel
                </button>
              ) : (
                <button
                  type="button"
                  className="studio-primary"
                  onClick={() => void send()}
                >
                  <Send size={16} />
                  Send
                </button>
              )}
            </div>

            {showParamsPanel && (
              <div
                style={{
                  marginTop: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid rgba(117, 157, 255, 0.25)',
                  backgroundColor: 'rgba(14, 22, 36, 0.7)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600, color: '#a5b4fc' }}>
                    Query Parameters (synced with URL)
                  </span>
                  <button
                    type="button"
                    className="studio-secondary"
                    style={{ minHeight: '26px', padding: '0 8px', fontSize: '11px' }}
                    onClick={() => {
                      const nextRows = [...queryRows, { id: `qp-${Date.now()}`, key: 'param', value: '' }]
                      setUrl(buildUrlWithQueryRows(url || 'http://localhost:3000/', nextRows))
                    }}
                  >
                    <Plus size={12} /> Add Param
                  </button>
                </div>
                {queryRows.length === 0 ? (
                  <span style={{ fontSize: '11.5px', color: '#8892b0' }}>
                    No query parameters on this URL yet.
                  </span>
                ) : (
                  queryRows.map((row, idx) => (
                    <div key={row.id} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="text"
                        value={row.key}
                        placeholder="key"
                        aria-label={`Query parameter ${idx + 1} key`}
                        onChange={(e) => {
                          const next = queryRows.map((r, i) =>
                            i === idx ? { ...r, key: e.target.value } : r
                          )
                          setUrl(buildUrlWithQueryRows(url, next))
                        }}
                        style={{ flex: 1, padding: '5px 8px', fontSize: '12px' }}
                      />
                      <input
                        type="text"
                        value={row.value}
                        placeholder="value"
                        aria-label={`Query parameter ${idx + 1} value`}
                        onChange={(e) => {
                          const next = queryRows.map((r, i) =>
                            i === idx ? { ...r, value: e.target.value } : r
                          )
                          setUrl(buildUrlWithQueryRows(url, next))
                        }}
                        style={{ flex: 2, padding: '5px 8px', fontSize: '12px' }}
                      />
                      <button
                        type="button"
                        aria-label={`Remove parameter ${row.key}`}
                        onClick={() => {
                          const next = queryRows.filter((_, i) => i !== idx)
                          setUrl(buildUrlWithQueryRows(url, next))
                        }}
                        style={{
                          padding: '5px 7px',
                          background: 'rgba(239, 68, 68, 0.12)',
                          border: '1px solid rgba(239, 68, 68, 0.3)',
                          color: '#fca5a5'
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {showEnvPanel && (
              <div
                style={{
                  marginTop: '10px',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid rgba(74, 222, 128, 0.25)',
                  backgroundColor: 'rgba(14, 22, 36, 0.7)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '12px', fontWeight: 600, color: '#86efac' }}>
                    Environment Variables (use {'{{KEY}}'} in URL, headers, or body)
                  </span>
                  <button
                    type="button"
                    className="studio-secondary"
                    style={{ minHeight: '26px', padding: '0 8px', fontSize: '11px' }}
                    onClick={() =>
                      persistEnvVars([
                        ...envVars,
                        { id: crypto.randomUUID(), key: '', value: '', enabled: true }
                      ])
                    }
                  >
                    <Plus size={12} /> Add Variable
                  </button>
                </div>
                {envVars.length === 0 ? (
                  <span style={{ fontSize: '11.5px', color: '#8892b0' }}>
                    Add variables like <code>BASE_URL</code> or <code>TOKEN</code> so saved
                    templates stay secret-free.
                  </span>
                ) : (
                  envVars.map((item) => (
                    <div key={item.id} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        aria-label={`Enable ${item.key || 'variable'}`}
                        onChange={(e) =>
                          persistEnvVars(
                            envVars.map((v) =>
                              v.id === item.id ? { ...v, enabled: e.target.checked } : v
                            )
                          )
                        }
                      />
                      <input
                        type="text"
                        value={item.key}
                        placeholder="VARIABLE_NAME"
                        onChange={(e) =>
                          persistEnvVars(
                            envVars.map((v) =>
                              v.id === item.id ? { ...v, key: e.target.value } : v
                            )
                          )
                        }
                        style={{ flex: 1, padding: '5px 8px', fontSize: '12px' }}
                      />
                      <input
                        type="password"
                        value={item.value}
                        placeholder="Value"
                        onChange={(e) =>
                          persistEnvVars(
                            envVars.map((v) =>
                              v.id === item.id ? { ...v, value: e.target.value } : v
                            )
                          )
                        }
                        style={{ flex: 2, padding: '5px 8px', fontSize: '12px' }}
                      />
                      <button
                        type="button"
                        aria-label={`Remove variable ${item.key}`}
                        onClick={() => persistEnvVars(envVars.filter((v) => v.id !== item.id))}
                        style={{
                          padding: '5px 7px',
                          background: 'rgba(239, 68, 68, 0.12)',
                          border: '1px solid rgba(239, 68, 68, 0.3)',
                          color: '#fca5a5'
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="api-form-grid">
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '6px'
                  }}
                >
                  <label htmlFor="api-headers" style={{ margin: 0 }}>
                    Headers <small>One per line: Name: Value</small>
                  </label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      style={{
                        fontSize: '11px',
                        padding: '2px 8px',
                        background: 'rgba(255,255,255,0.06)',
                        border: '1px solid rgba(255,255,255,0.1)',
                        borderRadius: '4px',
                        color: '#8baeff',
                        cursor: 'pointer'
                      }}
                      onClick={() => {
                        setHeaders((prev) => {
                          let next = appendMissingHeader(prev, 'Content-Type', 'application/json')
                          next = appendMissingHeader(next, 'Accept', 'application/json')
                          return next
                        })
                      }}
                    >
                      + JSON
                    </button>
                    <button
                      type="button"
                      style={{
                        fontSize: '11px',
                        padding: '2px 8px',
                        background: 'rgba(255,255,255,0.06)',
                        border: '1px solid rgba(255,255,255,0.1)',
                        borderRadius: '4px',
                        color: '#ffd54f',
                        cursor: 'pointer'
                      }}
                      onClick={() => {
                        setHeaders((prev) =>
                          appendMissingHeader(prev, 'Authorization', 'Bearer {{TOKEN}}')
                        )
                      }}
                    >
                      + Bearer
                    </button>
                  </div>
                </div>
                <textarea
                  id="api-headers"
                  value={headers}
                  onChange={(event) => setHeaders(event.target.value)}
                  placeholder={'Accept: application/json\nContent-Type: application/json'}
                  spellCheck={false}
                />
              </div>
              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '6px'
                  }}
                >
                  <label htmlFor="api-body" style={{ margin: 0 }}>
                    Body <small>Raw text or JSON</small>
                  </label>
                  <button
                    type="button"
                    disabled={method === 'GET' || method === 'HEAD' || !body.trim()}
                    onClick={formatJsonBody}
                    style={{
                      fontSize: '11px',
                      padding: '2px 8px',
                      background: 'rgba(255,255,255,0.06)',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: '4px',
                      color: '#8baeff',
                      cursor: 'pointer'
                    }}
                  >
                    Format JSON
                  </button>
                </div>
                <textarea
                  id="api-body"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder={'{\n  "name": "My project"\n}'}
                  spellCheck={false}
                  disabled={method === 'GET' || method === 'HEAD'}
                />
              </div>
            </div>
            <div className="api-request-footer" style={{ flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
                  Timeout
                  <select
                    aria-label="Request timeout"
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(Number(e.target.value))}
                    style={{ padding: '2px 6px', fontSize: '12px' }}
                  >
                    <option value={10_000}>10s</option>
                    <option value={30_000}>30s</option>
                    <option value={60_000}>60s</option>
                    <option value={120_000}>120s</option>
                  </select>
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={followRedirects}
                    onChange={(e) => setFollowRedirects(e.target.checked)}
                  />
                  Follow redirects
                </label>
                <span>2 MB request · 5 MB response</span>
              </div>
              {activeId && (
                <button type="button" onClick={cancelActiveRequest}>
                  <X size={14} /> Cancel request
                </button>
              )}
            </div>
          </section>
          {(error || notice) && (
            <div
              className={`studio-feedback ${error ? 'is-error' : 'is-success'}`}
              role={error ? 'alert' : 'status'}
            >
              {error || notice}
            </div>
          )}
          <section className="studio-card api-response-card" aria-labelledby="api-response-heading">
            <div className="studio-card-heading">
              <div>
                <span className="studio-step">02</span>
                <h2 id="api-response-heading">Response</h2>
              </div>
              {response && (
                <div className="api-response-meta">
                  <span style={{ color: getStatusColor(response.status), fontWeight: 600 }}>
                    {response.status} {response.statusText}
                  </span>
                  {response.redirectChain && response.redirectChain.length > 0 && (
                    <span title={response.redirectChain.map((h) => `${h.status} ${h.url}`).join(' -> ')}>
                      {response.redirectChain.map((h) => h.status).join(' → ')} → {response.status}
                    </span>
                  )}
                  <span>
                    <Clock3 size={13} /> {response.durationMs} ms
                  </span>
                  <span>{(response.sizeBytes / 1024).toFixed(1)} KB</span>
                </div>
              )}
            </div>
            {response ? (
              <>
                {[301, 302, 303, 307, 308].includes(response.status) &&
                  response.headers.location && (
                    <div className="studio-feedback" role="status">
                      {followRedirects
                        ? 'Redirect not followed (non-HTTP or invalid Location). Review the Location header.'
                        : `Redirect (${response.status}) to ${response.headers.location} — auto-follow is disabled.`}
                    </div>
                  )}
                {response.status === 403 &&
                  (response.body.includes('Just a moment...') ||
                    response.body.includes('cf-mitigated') ||
                    Boolean(response.headers['cf-ray'])) && (
                    <div
                      className="studio-feedback is-error"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        flexWrap: 'wrap'
                      }}
                      role="alert"
                    >
                      <span>
                        🛡️ <strong>Cloudflare Bot Challenge (403)</strong>: This endpoint requires
                        Cloudflare verification or native system cURL TLS handshake.
                      </span>
                      {onRunInTerminal && (
                        <button
                          type="button"
                          style={{
                            padding: '4px 10px',
                            backgroundColor: '#4f46e5',
                            border: 'none',
                            borderRadius: '4px',
                            color: '#fff',
                            fontSize: '11.5px',
                            fontWeight: 600,
                            cursor: 'pointer'
                          }}
                          onClick={() => {
                            const { resolvedUrl, resolvedHeaders, resolvedBody } =
                              getInterpolatedRequest()
                            onRunInTerminal(
                              axiosToCurl({
                                method,
                                url: resolvedUrl || url.trim(),
                                headers: resolvedHeaders,
                                body: resolvedBody
                              })
                            )
                          }}
                        >
                          Run in Terminal Instead
                        </button>
                      )}
                    </div>
                  )}
                <div
                  className="api-response-tabs"
                  style={{ flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}
                >
                  <button
                    type="button"
                    aria-pressed={responseTab === 'body'}
                    className={responseTab === 'body' ? 'is-active' : ''}
                    onClick={() => setResponseTab('body')}
                  >
                    Body
                  </button>
                  <button
                    type="button"
                    aria-pressed={responseTab === 'headers'}
                    className={responseTab === 'headers' ? 'is-active' : ''}
                    onClick={() => setResponseTab('headers')}
                  >
                    Headers ({Object.keys(response.headers).length})
                  </button>
                  <button
                    type="button"
                    aria-pressed={responseTab === 'axios'}
                    className={responseTab === 'axios' ? 'is-active' : ''}
                    onClick={() => setResponseTab('axios')}
                    style={{ color: '#818cf8' }}
                  >
                    <Code2 size={12} style={{ display: 'inline', marginRight: '3px' }} /> Axios Code
                  </button>
                  <button
                    type="button"
                    aria-pressed={responseTab === 'curl'}
                    className={responseTab === 'curl' ? 'is-active' : ''}
                    onClick={() => setResponseTab('curl')}
                    style={{ color: '#38bdf8' }}
                  >
                    <Terminal size={12} style={{ display: 'inline', marginRight: '3px' }} /> cURL
                  </button>
                  <button
                    type="button"
                    aria-pressed={responseTab === 'fetch'}
                    className={responseTab === 'fetch' ? 'is-active' : ''}
                    onClick={() => setResponseTab('fetch')}
                    style={{ color: '#4ade80' }}
                  >
                    Fetch
                  </button>
                  {responseTab === 'body' && (
                    <button
                      type="button"
                      onClick={() => setRawView((v) => !v)}
                      title="Toggle formatted vs raw response body"
                    >
                      {rawView ? 'Pretty' : 'Raw'}
                    </button>
                  )}
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      marginLeft: 'auto',
                      marginRight: '4px'
                    }}
                  >
                    <Search size={12} color="#8892b0" />
                    <input
                      type="text"
                      value={responseSearch}
                      onChange={(e) => setResponseSearch(e.target.value)}
                      placeholder="Filter lines..."
                      aria-label="Filter response lines"
                      style={{ width: '130px', padding: '3px 7px', fontSize: '11.5px' }}
                    />
                    {searchMatches && (
                      <span style={{ fontSize: '11px', color: '#a5b4fc' }}>
                        {searchMatches.count}
                      </span>
                    )}
                  </div>
                  <button type="button" onClick={downloadResponse} title="Download response">
                    <Download size={13} /> Save
                  </button>
                  <button
                    type="button"
                    className="api-copy"
                    onClick={() =>
                      void window.api
                        .writeClipboardText(responseText)
                        .then(() => setNotice(`${responseTab.toUpperCase()} copied to clipboard.`))
                        .catch(() => setError('Could not copy response.'))
                    }
                  >
                    <Copy size={14} /> Copy
                  </button>
                </div>
                {responseTab === 'body' && response.binaryPreviewDataUrl && (
                  <div
                    style={{
                      marginBottom: '10px',
                      padding: '12px',
                      borderRadius: '10px',
                      backgroundColor: 'rgba(0, 0, 0, 0.3)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      display: 'flex',
                      justifyContent: 'center'
                    }}
                  >
                    <img
                      src={response.binaryPreviewDataUrl}
                      alt="API response binary preview"
                      style={{ maxWidth: '100%', maxHeight: '320px', borderRadius: '6px' }}
                    />
                  </div>
                )}
                <pre
                  className="api-response-body"
                  style={{ maxHeight: '420px', overflowY: 'auto' }}
                >
                  {displayedResponseText || '(empty response)'}
                </pre>
                {response.truncated && (
                  <p className="api-truncated">Response preview stopped at 5 MB.</p>
                )}
                <small className="api-response-url">
                  <ArrowUpRight size={12} /> {response.url}
                </small>
              </>
            ) : (
              <div className="api-empty">
                <Braces size={28} />
                <h3>Ready when you are</h3>
                <p>
                  Enter an endpoint above or import a cURL command. Status, timing, headers, and
                  code will appear here.
                </p>
                <div
                  style={{
                    display: 'flex',
                    gap: '8px',
                    justifyContent: 'center',
                    marginTop: '12px'
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setShowImportModal(true)}
                    style={{
                      backgroundColor: 'rgba(99, 102, 241, 0.2)',
                      border: '1px solid rgba(99, 102, 241, 0.4)',
                      color: '#a5b4fc',
                      padding: '6px 14px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    <FileCode size={14} /> Paste cURL or Axios
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setUrl('http://127.0.0.1:3000/')
                      setMethod('GET')
                    }}
                  >
                    <Plus size={14} /> Use localhost:3000
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Import cURL / Axios Modal Dialog */}
      {showImportModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-curl-title"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.75)',
            backdropFilter: 'blur(6px)',
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px'
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowImportModal(false)
          }}
        >
          <div
            style={{
              backgroundColor: '#161922',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              borderRadius: '12px',
              width: '100%',
              maxWidth: '680px',
              padding: '24px',
              boxShadow: '0 20px 40px rgba(0,0,0,0.6)',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <FileCode size={20} color="#818cf8" />
                <h3 id="import-curl-title" style={{ margin: 0, fontSize: '16px', color: '#fff' }}>
                  Import cURL, Axios, or fetch Request
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#94a3b8',
                  cursor: 'pointer'
                }}
              >
                <X size={18} />
              </button>
            </div>
            <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', lineHeight: 1.5 }}>
              Paste a cURL command (including Chrome DevTools <code>$&apos;...&apos;</code>{' '}
              quoting, <code>-G</code>, <code>-b</code> cookies) or an Axios / fetch JS snippet.
            </p>
            <textarea
              value={importCurlText}
              onChange={(e) => setImportCurlText(e.target.value)}
              placeholder={`curl 'https://api.example.com/data' \\\n  -H 'accept: */*' \\\n  -b 'session=abc; token=xyz'`}
              rows={8}
              spellCheck={false}
              style={{
                width: '100%',
                backgroundColor: 'rgba(0, 0, 0, 0.45)',
                border: '1px solid rgba(255, 255, 255, 0.15)',
                borderRadius: '8px',
                padding: '12px',
                color: '#f8fafc',
                fontSize: '12.5px',
                fontFamily: 'ui-monospace, monospace',
                resize: 'vertical',
                outline: 'none'
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => {
                  setImportCurlText(
                    `curl 'https://jsonplaceholder.typicode.com/posts' \\\n  -X POST \\\n  -H 'Content-Type: application/json' \\\n  -H 'Accept: application/json' \\\n  -d '{"title":"Nexus API Test","body":"Verify HTTP runner","userId":1}'`
                  )
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#60a5fa',
                  fontSize: '12px',
                  cursor: 'pointer',
                  textDecoration: 'underline'
                }}
              >
                Insert Sample Request
              </button>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.08)',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    borderRadius: '6px',
                    padding: '8px 14px',
                    color: '#e2e8f0',
                    fontSize: '12.5px',
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
                {onRunInTerminal && (
                  <button
                    type="button"
                    onClick={() => {
                      const cmd = importCurlText.trim()
                      if (!cmd) {
                        setError('Please paste a cURL command first.')
                        return
                      }
                      setShowImportModal(false)
                      setImportCurlText('')
                      onRunInTerminal(cmd)
                      setNotice('cURL command launched in terminal pane.')
                    }}
                    style={{
                      backgroundColor: 'rgba(56, 189, 248, 0.18)',
                      border: '1px solid rgba(56, 189, 248, 0.4)',
                      borderRadius: '6px',
                      padding: '8px 14px',
                      color: '#38bdf8',
                      fontSize: '12.5px',
                      fontWeight: 600,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px'
                    }}
                    title="Launch directly in a terminal pane"
                  >
                    <Terminal size={14} /> Run in Terminal
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleImportCurl(false)}
                  style={{
                    backgroundColor: 'rgba(99, 102, 241, 0.25)',
                    border: '1px solid rgba(99, 102, 241, 0.5)',
                    borderRadius: '6px',
                    padding: '8px 14px',
                    color: '#c7d2fe',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  Parse & Load
                </button>
                <button
                  type="button"
                  onClick={() => handleImportCurl(true)}
                  style={{
                    backgroundColor: '#4f46e5',
                    border: 'none',
                    borderRadius: '6px',
                    padding: '8px 16px',
                    color: '#fff',
                    fontSize: '12.5px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  <Play size={14} /> Parse & Send
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
