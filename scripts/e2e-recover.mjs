import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Load the app's TypeScript with its own Vite installation, without starting an HTTP server.
const app = new URL('../app/', import.meta.url)
const requireFromApp = createRequire(new URL('package.json', app))
const { runnerImport } = await import(pathToFileURL(requireFromApp.resolve('vite')).href)
const entry = fileURLToPath(new URL('scripts/e2e-recover.ts', app))
const { module: { runRecovery } } = await runnerImport(entry, { root: fileURLToPath(app) })

try {
  await runRecovery()
} catch (error) {
  console.error('Local recovery e2e failed.', error.shortMessage || error.message || error)
  process.exitCode = 1
}
