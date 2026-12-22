export interface ParsedCurl {
  url: string
  method: string
  headers: Record<string, string>
  body: string
  cookies?: string
}

function decodeAnsiCQuoted(raw: string): string {
  return raw.replace(/\\([abfnrtv\\'"?]|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/g, (_m, seq: string) => {
    switch (seq[0]) {
      case 'a':
        return '\x07'
      case 'b':
        return '\b'
      case 'f':
        return '\f'
      case 'n':
        return '\n'
      case 'r':
        return '\r'
      case 't':
        return '\t'
      case 'v':
        return '\v'
      case '\\':
        return '\\'
      case "'":
        return "'"
      case '"':
        return '"'
      case '?':
        return '?'
      case 'x':
      case 'u':
        return String.fromCharCode(parseInt(seq.slice(1), 16))
      default:
        return seq
    }
  })
}

/**
 * Tokenize a command-line string respecting single, double, and ANSI-C ($'...') quotes.
 */
function tokenizeArgs(cmd: string): string[] {
  // Normalize escaped newlines (e.g. trailing backslash on line continuation)
  const normalized = cmd.replace(/\\\r?\n/g, ' ')
  const tokens: string[] = []
  let current = ''
  let inSingleQuote = false
  let inDoubleQuote = false
  let inAnsiCQuote = false
  let escapeNext = false

  for (let i = 0; i < normalized.length; i++) {
    const char = normalized[i]

    if (inAnsiCQuote) {
      if (char === '\\' && i + 1 < normalized.length) {
        const rest = normalized.slice(i)
        const hexOrUni = rest.match(/^\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/)
        if (hexOrUni) {
          current += decodeAnsiCQuoted(hexOrUni[0])
          i += hexOrUni[0].length - 1
          continue
        }
        current += decodeAnsiCQuoted(`\\${normalized[i + 1]}`)
        i++
        continue
      }
      if (char === "'") {
        inAnsiCQuote = false
        continue
      }
      current += char
      continue
    }

    if (escapeNext) {
      current += char
      escapeNext = false
      continue
    }

    if (char === '\\' && !inSingleQuote) {
      escapeNext = true
      continue
    }

    if (
      char === '$' &&
      !inSingleQuote &&
      !inDoubleQuote &&
      normalized[i + 1] === "'"
    ) {
      inAnsiCQuote = true
      i++
      continue
    }

    if (char === "'" && !inDoubleQuote) {
      inSingleQuote = !inSingleQuote
      continue
    }

    if (char === '"' && !inSingleQuote) {
      inDoubleQuote = !inDoubleQuote
      continue
    }

    if (/\s/.test(char) && !inSingleQuote && !inDoubleQuote) {
      if (current.length > 0) {
        tokens.push(current)
        current = ''
      }
      continue
    }

    current += char
  }

  if (current.length > 0) {
    tokens.push(current)
  }

  return tokens
}

/**
 * Parse a standard or complex cURL command (including -H, -b cookies, -d data, -X method, URLs).
 */
export function parseCurlCommand(rawCmd: string): ParsedCurl {
  const trimmed = rawCmd.trim()
  const tokens = tokenizeArgs(trimmed)

  let url = ''
  let method = ''
  const headers: Record<string, string> = {}
  let body = ''
  let cookies = ''

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]

    // Skip the curl binary name
    if (i === 0 && (token.toLowerCase() === 'curl' || token.toLowerCase().endsWith('/curl'))) {
      continue
    }

    // URL: --url <url> or --url=<url>
    if (token === '--url') {
      if (i + 1 < tokens.length) {
        url = tokens[++i].replace(/^['"]|['"]$/g, '')
      }
      continue
    }
    if (token.startsWith('--url=')) {
      url = token.slice(6).replace(/^['"]|['"]$/g, '')
      continue
    }

    // Method: -X, --request, or -XPOST
    if (token === '-X' || token === '--request') {
      if (i + 1 < tokens.length) {
        method = tokens[++i].toUpperCase()
      }
      continue
    }
    if (token.startsWith('-X') && token.length > 2) {
      method = token.slice(2).toUpperCase()
      continue
    }
    if (token.startsWith('--request=')) {
      method = token.slice(10).toUpperCase()
      continue
    }

    // Headers: -H, --header, or -H'Header: val'
    if (token === '-H' || token === '--header') {
      if (i + 1 < tokens.length) {
        const headerStr = tokens[++i]
        const colonIdx = headerStr.indexOf(':')
        if (colonIdx > 0) {
          const key = headerStr.slice(0, colonIdx).trim()
          const val = headerStr.slice(colonIdx + 1).trim()
          headers[key] = val
        }
      }
      continue
    }
    if (token.startsWith('-H') && token.length > 2) {
      const headerStr = token.slice(2).replace(/^['"]|['"]$/g, '')
      const colonIdx = headerStr.indexOf(':')
      if (colonIdx > 0) {
        const key = headerStr.slice(0, colonIdx).trim()
        const val = headerStr.slice(colonIdx + 1).trim()
        headers[key] = val
      }
      continue
    }
    if (token.startsWith('--header=')) {
      const headerStr = token.slice(9).replace(/^['"]|['"]$/g, '')
      const colonIdx = headerStr.indexOf(':')
      if (colonIdx > 0) {
        const key = headerStr.slice(0, colonIdx).trim()
        const val = headerStr.slice(colonIdx + 1).trim()
        headers[key] = val
      }
      continue
    }

    // JSON flag: --json
    if (token === '--json') {
      if (i + 1 < tokens.length) {
        body = tokens[++i]
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json'
        }
        if (!headers['Accept'] && !headers['accept']) {
          headers['Accept'] = 'application/json'
        }
        if (!method) method = 'POST'
      }
      continue
    }
    if (token.startsWith('--json=')) {
      body = token.slice(7)
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json'
      }
      if (!headers['Accept'] && !headers['accept']) {
        headers['Accept'] = 'application/json'
      }
      if (!method) method = 'POST'
      continue
    }

    // User-Agent: -A, --user-agent
    if (token === '-A' || token === '--user-agent') {
      if (i + 1 < tokens.length) {
        headers['User-Agent'] = tokens[++i]
      }
      continue
    }
    if (token.startsWith('--user-agent=')) {
      headers['User-Agent'] = token.slice(13)
      continue
    }

    // Referer: -e, --referer
    if (token === '-e' || token === '--referer') {
      if (i + 1 < tokens.length) {
        headers['Referer'] = tokens[++i]
      }
      continue
    }
    if (token.startsWith('--referer=')) {
      headers['Referer'] = token.slice(10)
      continue
    }

    // Cookies: -b, --cookie, or -b'cookie'
    if (token === '-b' || token === '--cookie') {
      if (i + 1 < tokens.length) {
        cookies = tokens[++i]
        headers['Cookie'] = cookies
      }
      continue
    }
    if (token.startsWith('-b') && token.length > 2) {
      cookies = token.slice(2).replace(/^['"]|['"]$/g, '')
      headers['Cookie'] = cookies
      continue
    }
    if (token.startsWith('--cookie=')) {
      cookies = token.slice(9).replace(/^['"]|['"]$/g, '')
      headers['Cookie'] = cookies
      continue
    }

    // Body: -d, --data, --data-raw, --data-binary, --data-ascii, --data-urlencode, or -d'...'
    if (
      token === '-d' ||
      token === '--data' ||
      token === '--data-raw' ||
      token === '--data-binary' ||
      token === '--data-ascii' ||
      token === '--data-urlencode'
    ) {
      if (i + 1 < tokens.length) {
        let dataVal = tokens[++i]
        if (token === '--data-urlencode') {
          const eqIdx = dataVal.indexOf('=')
          dataVal =
            eqIdx >= 0
              ? `${encodeURIComponent(dataVal.slice(0, eqIdx))}=${encodeURIComponent(dataVal.slice(eqIdx + 1))}`
              : encodeURIComponent(dataVal)
        }
        body = body ? `${body}&${dataVal}` : dataVal
        if (!method) method = 'POST'
      }
      continue
    }
    if (token.startsWith('-d') && token.length > 2) {
      const dataVal = token.slice(2).replace(/^['"]|['"]$/g, '')
      body = body ? `${body}&${dataVal}` : dataVal
      if (!method) method = 'POST'
      continue
    }
    if (token.startsWith('--data=') || token.startsWith('--data-raw=') || token.startsWith('--data-binary=')) {
      const eqIdx = token.indexOf('=')
      const dataVal = token.slice(eqIdx + 1).replace(/^['"]|['"]$/g, '')
      body = body ? `${body}&${dataVal}` : dataVal
      if (!method) method = 'POST'
      continue
    }

    // Multipart form: -F, --form, --form-string
    if (token === '-F' || token === '--form' || token === '--form-string') {
      if (i + 1 < tokens.length) {
        const part = tokens[++i]
        body = body ? `${body}\n${part}` : part
        if (!method) method = 'POST'
      }
      continue
    }

    // GET query mode: -G, --get
    if (token === '-G' || token === '--get') {
      method = 'GET'
      continue
    }

    // User authentication: -u, --user
    if (token === '-u' || token === '--user') {
      if (i + 1 < tokens.length) {
        const userPass = tokens[++i]
        try {
          const encoded =
            typeof btoa !== 'undefined'
              ? btoa(unescape(encodeURIComponent(userPass)))
              : Buffer.from(userPass, 'utf-8').toString('base64')
          headers['Authorization'] = `Basic ${encoded}`
        } catch {
          // Ignore encoding errors
        }
      }
      continue
    }

    // Skip parameters of options with values
    if (
      token === '-m' ||
      token === '--max-time' ||
      token === '--connect-timeout' ||
      token === '--retry' ||
      token === '--retry-delay' ||
      token === '-o' ||
      token === '--output'
    ) {
      if (i + 1 < tokens.length) i++
      continue
    }

    // Skip common boolean flags
    if (
      [
        '-s',
        '--silent',
        '-S',
        '--show-error',
        '-k',
        '--insecure',
        '-L',
        '--location',
        '-i',
        '--include',
        '-I',
        '--head',
        '-v',
        '--verbose',
        '--compressed',
        '--raw',
        '-g',
        '--globoff',
        '-f',
        '--fail'
      ].includes(token)
    ) {
      if (token === '-I' || token === '--head') {
        if (!method) method = 'HEAD'
      }
      continue
    }

    // URL detection (arguments without leading dash)
    if (!token.startsWith('-') && !url) {
      const cleanUrl = token.replace(/^['"]|['"]$/g, '')
      if (cleanUrl.startsWith('http://') || cleanUrl.startsWith('https://')) {
        url = cleanUrl
      }
    }
  }

  // Fallback URL regex if tokenizer did not catch it
  if (!url) {
    const urlMatch = trimmed.match(/https?:\/\/[^\s'")]+/i)
    if (urlMatch) {
      url = urlMatch[0]
    }
  }

  if (!method) {
    method = body ? 'POST' : 'GET'
  }

  // If -G / --get was used with -d data, append data as query string parameters
  if (method === 'GET' && body && url) {
    try {
      const parsedUrl = new URL(url)
      const params = new URLSearchParams(body)
      for (const [k, v] of params.entries()) {
        parsedUrl.searchParams.append(k, v)
      }
      url = parsedUrl.toString()
      body = ''
    } catch {
      // keep raw url/body if URL parsing fails
    }
  }

  return {
    url,
    method,
    headers,
    body,
    cookies
  }
}

/**
 * Parse either a raw cURL command or an Axios/fetch JS snippet into a structured request.
 */
export function parseApiImport(rawInput: string): ParsedCurl {
  const trimmed = rawInput.trim()
  if (/^(?:curl|\/[^\s]*\/curl)\b/i.test(trimmed) || !/\b(?:axios|fetch)\s*[(.]/i.test(trimmed)) {
    return parseCurlCommand(trimmed)
  }

  // Support axios.get/post/put/patch/delete(url, ...) or axios({ method, url, headers, data }) or fetch(url, { ... })
  let method = ''
  let url = ''
  const headers: Record<string, string> = {}
  let body = ''

  const shorthandMatch = trimmed.match(
    /\baxios\.(get|post|put|patch|delete|head|options)\s*\(\s*(['"`])((?:\\.|(?!\2).)+)\2/i
  )
  const fetchMatch = trimmed.match(/\bfetch\s*\(\s*(['"`])((?:\\.|(?!\1).)+)\1/i)
  if (shorthandMatch) {
    method = shorthandMatch[1].toUpperCase()
    url = shorthandMatch[3]
  } else if (fetchMatch) {
    url = fetchMatch[2]
  }

  if (!url) {
    const urlProp = trimmed.match(/\burl\s*:\s*(['"`])((?:\\.|(?!\1).)+)\1/)
    if (urlProp) url = urlProp[2]
  }

  if (!method) {
    const methodProp = trimmed.match(/\bmethod\s*:\s*(['"`])([a-zA-Z]+)\1/)
    if (methodProp) method = methodProp[2].toUpperCase()
  }

  const headersBlock = trimmed.match(/\bheaders\s*:\s*\{([\s\S]*?)\}/)
  if (headersBlock) {
    const pairs = headersBlock[1].matchAll(
      /(?:(['"])((?:\\.|(?!\1).)+)\1|([A-Za-z0-9_-]+))\s*:\s*(['"])((?:\\.|(?!\4).)*)\4/g
    )
    for (const m of pairs) {
      const k = (m[2] || m[3] || '').trim()
      const v = m[5] || ''
      if (k) headers[k] = v
    }
  }

  const dataProp = trimmed.match(/\b(?:data|body)\s*:\s*(\{[\s\S]*?\}|\[[\s\S]*?\]|(['"`])(?:\\.|(?!\2)[\s\S])*\2)/)
  if (dataProp) {
    const rawData = dataProp[1].trim()
    if (rawData.startsWith("'") || rawData.startsWith('"') || rawData.startsWith('`')) {
      try {
        body = rawData.startsWith('"') ? JSON.parse(rawData) : rawData.slice(1, -1)
      } catch {
        body = rawData.slice(1, -1)
      }
    } else {
      try {
        // Normalize simple unquoted JS object keys or single-quoted strings when valid JSON-like
        JSON.parse(rawData)
        body = rawData
      } catch {
        body = rawData
      }
    }
  }

  if (!method) {
    method = body ? 'POST' : 'GET'
  }

  return { url, method, headers, body }
}

/**
 * Generate formatted, clean Axios JavaScript/TypeScript code from ParsedCurl.
 */
export function curlToAxios(parsed: ParsedCurl): string {
  const method = (parsed.method || 'GET').toLowerCase()
  const hasHeaders = Object.keys(parsed.headers).length > 0
  const hasBody = Boolean(parsed.body) && method !== 'get' && method !== 'head'

  const headerLines = hasHeaders
    ? Object.entries(parsed.headers)
        .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
        .join(',\n')
    : ''

  let dataVal = 'undefined'
  if (hasBody) {
    try {
      // If it's valid JSON, format as object literal
      JSON.parse(parsed.body)
      dataVal = parsed.body
    } catch {
      dataVal = JSON.stringify(parsed.body)
    }
  }

  let code = `import axios from 'axios'\n\n`
  code += `async function executeRequest() {\n`
  code += `  try {\n`
  code += `    const response = await axios({\n`
  code += `      method: ${JSON.stringify(method)},\n`
  code += `      url: ${JSON.stringify(parsed.url)},\n`

  if (hasHeaders) {
    code += `      headers: {\n${headerLines}\n      },\n`
  }

  if (hasBody) {
    code += `      data: ${dataVal}\n`
  }

  code += `    })\n\n`
  code += `    console.log('Status:', response.status)\n`
  code += `    console.log('Data:', response.data)\n`
  code += `    return response.data\n`
  code += `  } catch (error) {\n`
  code += `    console.error('Request failed:', error)\n`
  code += `    throw error\n`
  code += `  }\n`
  code += `}\n\n`
  code += `executeRequest()`

  return code
}

/**
 * Convert structured request options into an executable, formatted cURL command.
 */
export function axiosToCurl(opts: {
  method?: string
  url: string
  headers?: Record<string, string>
  body?: string
}): string {
  const method = (opts.method || 'GET').toUpperCase()
  let curl = `curl '${opts.url.replace(/'/g, "'\\''")}'`

  if (method !== 'GET') {
    curl += ` \\\n  -X ${method}`
  }

  if (opts.headers) {
    for (const [k, v] of Object.entries(opts.headers)) {
      if (!v) continue
      if (k.toLowerCase() === 'cookie') {
        curl += ` \\\n  -b '${v.replace(/'/g, "'\\''")}'`
      } else {
        curl += ` \\\n  -H '${k}: ${v.replace(/'/g, "'\\''")}'`
      }
    }
  }

  if (opts.body && method !== 'GET' && method !== 'HEAD') {
    curl += ` \\\n  --data-raw '${opts.body.replace(/'/g, "'\\''")}'`
  }

  return curl
}

/**
 * Generate native browser fetch() code from ParsedCurl.
 */
export function curlToFetch(parsed: ParsedCurl): string {
  const method = (parsed.method || 'GET').toUpperCase()
  const hasHeaders = Object.keys(parsed.headers).length > 0
  const hasBody = Boolean(parsed.body) && method !== 'GET' && method !== 'HEAD'

  const headerLines = hasHeaders
    ? Object.entries(parsed.headers)
        .map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
        .join(',\n')
    : ''

  let code = `const response = await fetch(${JSON.stringify(parsed.url)}, {\n`
  code += `  method: ${JSON.stringify(method)},\n`

  if (hasHeaders) {
    code += `  headers: {\n${headerLines}\n  },\n`
  }

  if (hasBody) {
    code += `  body: ${JSON.stringify(parsed.body)}\n`
  }

  code += `})\n`
  code += `const contentType = response.headers.get('content-type') || ''\n`
  code += `const data = contentType.includes('application/json')\n`
  code += `  ? await response.json()\n`
  code += `  : await response.text()\n`
  code += `console.log(response.status, data)`

  return code
}
