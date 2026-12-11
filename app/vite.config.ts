import { defineConfig, type Plugin } from 'vite'
import { proofFiles, readProofAsset } from './scripts/prover-assets.ts'

function proofAssets(): Plugin {
  return {
    name: 'recovery-proof-assets',
    configureServer(server) {
      server.middlewares.use('/smr-prover', async (request, response, next) => {
        const name = (request.url ?? '').slice(1)
        if (!Object.hasOwn(proofFiles, name)) return next()
        try {
          const bytes = await readProofAsset(name)
          response.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'application/octet-stream')
          response.end(bytes)
        } catch (error) { next(error) }
      })
    },
    async generateBundle() {
      for (const name of Object.keys(proofFiles)) {
        this.emitFile({ type: 'asset', fileName: 'smr-prover/' + name, source: await readProofAsset(name) })
      }
    },
  }
}

const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
export default defineConfig({
  plugins: [proofAssets()], worker: { format: 'es' },
  build: { target: 'esnext' },
  server: { headers }, preview: { headers },
})
