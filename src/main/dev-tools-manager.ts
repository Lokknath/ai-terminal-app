import { ipcMain } from 'electron'
import { exec, execFile } from 'child_process'
import { promisify } from 'util'
import path from 'path'
import os from 'os'
import fs from 'fs'

const execPromise = promisify(exec)
const execFilePromise = promisify(execFile)

export interface ListeningPort {
  port: number
  pid: number
  command: string
  user: string
}

export interface GitBranchInfo {
  isGit: boolean
  branch?: string
  dirty?: boolean
  modifiedCount?: number
}

function resolvePath(dirPath?: string): string {
  if (!dirPath || dirPath === '~') return os.homedir()
  if (dirPath.startsWith('~/')) return path.join(os.homedir(), dirPath.slice(2))
  return path.resolve(dirPath)
}

async function listListeningPorts(): Promise<ListeningPort[]> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFilePromise('netstat', ['-ano', '-p', 'tcp'], { timeout: 3000 })
      const ports: ListeningPort[] = []
      const lines = stdout.split('\n')
      for (const line of lines) {
        const match = line.trim().match(/^TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)$/i)
        if (match) {
          const port = parseInt(match[1], 10)
          const pid = parseInt(match[2], 10)
          if (port > 0 && pid > 0) {
            ports.push({ port, pid, command: 'process', user: '' })
          }
        }
      }
      return ports
    }

    // macOS and Linux
    const { stdout } = await execFilePromise('lsof', ['-iTCP', '-sTCP:LISTEN', '-n', '-P'], {
      timeout: 3500
    })
    const lines = stdout.split('\n').filter(Boolean)
    const results: ListeningPort[] = []
    const seen = new Set<string>()

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line) continue

      const portMatch =
        line.match(/:(\d+)\s*(?:\(LISTEN\))?$/) || line.match(/:(\d+)\s+\(LISTEN\)/)
      if (!portMatch) continue
      const port = parseInt(portMatch[1], 10)

      const procMatch = line.match(/^([^\n]+?)\s+(\d+)\s+(\S+)\s+\S+\s+(?:IPv4|IPv6)/)
      if (procMatch) {
        const command = procMatch[1].trim()
        const pid = parseInt(procMatch[2], 10)
        const user = procMatch[3]
        const key = `${port}-${pid}`
        if (!seen.has(key) && port > 0 && pid > 0) {
          seen.add(key)
          results.push({ port, pid, command, user })
        }
      } else {
        const parts = line.split(/\s+/)
        if (parts.length >= 9) {
          const pid = parseInt(parts[1], 10)
          const command = parts[0]
          const user = parts[2]
          const key = `${port}-${pid}`
          if (!seen.has(key) && port > 0 && pid > 0) {
            seen.add(key)
            results.push({ port, pid, command, user })
          }
        }
      }
    }

    return results.sort((a, b) => a.port - b.port)
  } catch {
    return []
  }
}

export function isValidTargetPid(pid: unknown): pid is number {
  return (
    typeof pid === 'number' &&
    Number.isInteger(pid) &&
    pid > 1 &&
    pid !== process.pid &&
    pid !== process.ppid
  )
}

export function initDevToolsManager(): void {
  // ─── Dev Port Manager ───────────────────────────
  ipcMain.handle('get-listening-ports', async (): Promise<ListeningPort[]> => {
    return listListeningPorts()
  })

  ipcMain.handle('kill-port-process', async (_event, pid: number): Promise<boolean> => {
    if (!isValidTargetPid(pid)) return false
    const activePorts = await listListeningPorts()
    if (!activePorts.some((p) => p.pid === pid)) return false

    try {
      if (process.platform === 'win32') {
        await execFilePromise('taskkill', ['/F', '/T', '/PID', String(pid)])
        return true
      }

      // Ask politely with SIGTERM before escalating to SIGKILL
      try {
        await execFilePromise('pkill', ['-TERM', '-P', String(pid)])
      } catch {
        /* ignore if no child processes */
      }
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        /* process may already be exiting */
      }

      await new Promise((resolve) => setTimeout(resolve, 250))

      let stillAlive = false
      try {
        process.kill(pid, 0)
        stillAlive = true
      } catch {
        stillAlive = false
      }

      if (stillAlive) {
        try {
          await execFilePromise('pkill', ['-KILL', '-P', String(pid)])
        } catch {
          /* ignore */
        }
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          /* ignore */
        }
      }
      return true
    } catch {
      return false
    }
  })

  // ─── Git Branch & Workspace Info ────────────────
  ipcMain.handle('get-git-info', async (_event, cwd: string): Promise<GitBranchInfo> => {
    try {
      const resolved = resolvePath(cwd)
      if (!fs.existsSync(resolved)) {
        return { isGit: false }
      }

      const branchRes = await execPromise('git rev-parse --abbrev-ref HEAD', {
        cwd: resolved,
        timeout: 2000
      }).catch(() => null)

      if (!branchRes || !branchRes.stdout.trim()) {
        return { isGit: false }
      }

      const branch = branchRes.stdout.trim()

      const statusRes = await execPromise('git status -s', {
        cwd: resolved,
        timeout: 2000
      }).catch(() => ({ stdout: '' }))

      const statusLines = statusRes.stdout.trim().split('\n').filter(Boolean)
      const dirty = statusLines.length > 0

      return {
        isGit: true,
        branch,
        dirty,
        modifiedCount: statusLines.length
      }
    } catch {
      return { isGit: false }
    }
  })
}
