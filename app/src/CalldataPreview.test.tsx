import { renderToStaticMarkup } from 'react-dom/server'
import { encodeFunctionData } from 'viem'
import { expect, it } from 'vitest'
import { CalldataPreview } from './CalldataPreview'
import { recoveryCallsAbi } from './core/calldata'

it('shows the account action and owner for a known call', () => {
  const owner = '0x1111111111111111111111111111111111111111'
  const calldata = encodeFunctionData({ abi: recoveryCallsAbi, functionName: 'recover', args: [owner] })
  const html = renderToStaticMarkup(<CalldataPreview calldata={calldata} />)
  expect(html).toContain(`Change the account owner to ${owner}`)
  expect(html).not.toContain(calldata)
})

it('keeps the warning visible and raw bytes solely inside a closed disclosure', () => {
  const html = renderToStaticMarkup(<CalldataPreview calldata="0xdeadbeef" />)
  const disclosure = '<details><summary>Show raw calldata</summary><code>0xdeadbeef</code></details>'
  expect(html).toContain(disclosure)
  expect(html.replace(disclosure, '')).toMatch(/^<p role="alert"><strong>Warning[^<]*<\/strong><\/p>$/)
  expect(html.replace(disclosure, '')).not.toContain('0xdeadbeef')
})
