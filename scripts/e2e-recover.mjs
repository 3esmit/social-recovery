import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Use the app's TypeScript and dependency resolution without starting a web server.
const app = new URL('../app/', import.meta.url)
const requireFromApp = createRequire(new URL('package.json', app))
const { runnerImport } = await import(pathToFileURL(requireFromApp.resolve('vite')).href)
const entry = fileURLToPath(new URL('scripts/e2e-recover.ts', app))
try {
  const { module } = await runnerImport(entry, { root: fileURLToPath(app) })
  await module.runRecovery(process.env.SMR_RPC_URL ?? 'http://127.0.0.1:8545')
} catch (error) {
  console.error('SMR recovery e2e failed.', error.shortMessage || error.message || error)
  process.exitCode = 1
}
