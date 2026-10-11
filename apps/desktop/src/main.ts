import path from 'node:path'
import { app, BrowserWindow } from 'electron'

/**
 * Desktop shell. Two modes, chosen at launch:
 *  - cloud (ships first): a window over the hosted web app. Identity is Firebase, data is the cloud API.
 *  - local (designed in now): starts the API in-process with PGlite in the user's data directory,
 *    uses the single local identity, and loads the bundled web build against it. See ./local.ts.
 */
const mode = (process.env.WEFTOTUM_MODE ?? 'cloud') as 'cloud' | 'local'
const cloudUrl = process.env.WEFTOTUM_WEB_URL ?? 'https://app.weftotum.ai'

async function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    title: 'Way To Finish',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  if (mode === 'local') {
    const { startLocal } = await import('./local')
    const { port } = await startLocal(path.join(app.getPath('userData'), 'graph'))
    await win.loadURL(`http://127.0.0.1:${port}`)
  } else {
    await win.loadURL(cloudUrl)
  }
}

app.whenReady().then(createWindow)
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void createWindow() })
