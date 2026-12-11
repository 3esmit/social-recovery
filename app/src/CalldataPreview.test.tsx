import { renderToStaticMarkup } from 'react-dom/server'
import { encodeFunctionData } from 'viem'
import { expect, it } from 'vitest'
import { CalldataPreview } from './CalldataPreview'
import { recoveryCallsAbi } from './core/calldata'

it('explains the owner change in plain language and abbreviates the address', () => {
  const owner = '0x1111111111111111111111111111111111111111'
  const calldata = encodeFunctionData({ abi: recoveryCallsAbi, functionName: 'recover', args: [owner] })
  const html = renderToStaticMarkup(<CalldataPreview calldata={calldata} />)
  expect(html).toContain('control of this account moves to')
  expect(html).toContain('…')
  expect(html).not.toContain(calldata)
})

it('keeps raw bytes solely inside a closed technical disclosure', () => {
  const html = renderToStaticMarkup(<CalldataPreview calldata="0xdeadbeef" />)
  expect(html).toMatch(/<details><summary>Technical details<\/summary>.*0xdeadbeef.*<\/details>/)
  const visible = html.replace(/<details>.*<\/details>/s, '')
  expect(visible).toContain('role="alert"')
  expect(visible).not.toContain('0xdeadbeef')
})
