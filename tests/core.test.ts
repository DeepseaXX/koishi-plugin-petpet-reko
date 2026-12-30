import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createCanvas } from '@napi-rs/canvas'
import { isOpenIdLike, sanitizeDisplayName } from '../src/bot/avatar-resolver'
import { extractTargetsFromSession, stripLeadingBotMention } from '../src/bot/parser'
import { applyFilterPipeline } from '../src/core/filters'
import { evaluateLength } from '../src/core/length'
import { convertOldTemplate, loadTemplateFromDir } from '../src/core/old-converter'
import { renderTemplate } from '../src/core/renderer'
import { expandTextTemplate } from '../src/core/text'
import { FontManager } from '../src/service/font-manager'
import { renderTemplatePreviewGrid } from '../src/service/preview'

async function makeTestPng(color: string, w = 128, h = 128): Promise<Buffer> {
  const c = createCanvas(w, h)
  const ctx = c.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(16, 16, w - 32, h - 32)
  return c.encode('png')
}

test('TextStringTemplate nested defaults and short vars', () => {
  assert.equal(expandTextTemplate('誓死效忠${0:-${to:-ta}}', {}), '誓死效忠ta')
  assert.equal(expandTextTemplate('誓死效忠${0:-${to:-ta}}', { to: '小明' }), '誓死效忠小明')
  assert.equal(expandTextTemplate('誓死效忠${0:-${to:-ta}}', { '0': '大明', to: '小明' }), '誓死效忠大明')
  assert.equal(expandTextTemplate('Hello $from!', { from: 'Koishi' }), 'Hello Koishi!')
})

test('LengthEngine expressions with units, vars, and min/max', () => {
  const ctx = {
    vw: 800,
    vh: 600,
    cw: 100,
    ch: 50,
    vars: { to_width: 300, to_height: 200 },
  }
  assert.equal(evaluateLength('50vw + 10px', ctx), 410)
  assert.equal(evaluateLength('100cw', ctx), 100)
  assert.equal(evaluateLength('min(240/to_width, 240/to_height) * to_width', ctx), 240)
  assert.equal(evaluateLength('max(10, 20, 5)', ctx), 20)
})

test('OldTemplateConverter converts data.json structure', () => {
  const tpl = convertOldTemplate(
    'test_old',
    {
      type: 'IMG',
      alias: ['测试旧版'],
      avatar: [{ type: 'TO', pos: [10, 20, 100, 100], round: true, avatarOnTop: true }],
      text: [{ text: '你好$txt1[世界]', pos: [50, 80], align: 'CENTER', wrap: 'ZOOM', size: 32 }],
    },
    process.cwd(),
  )
  assert.equal(tpl.type, 'image')
  assert.deepEqual(tpl.metadata.alias, ['测试旧版'])
  const txtEl = tpl.elements.find((e) => e.type === 'text')
  assert.ok(txtEl && txtEl.type === 'text')
  assert.equal(txtEl.text, '你好${0:-世界}')
  assert.equal(txtEl.baseline, 'middle')
})

test('QQ Official OpenID sanitization & wake-up mention stripping', () => {
  const openId = 'A1B2C3D4E5F60718293A4B5C6D7E8F90'
  assert.equal(isOpenIdLike(openId), true)
  assert.equal(sanitizeDisplayName(openId, openId), '')
  assert.equal(sanitizeDisplayName('正常昵称', openId), '正常昵称')

  const stripped = stripLeadingBotMention(
    [
      { type: 'at', attrs: { id: 'BOT_ID' }, children: [] } as never,
      { type: 'text', attrs: { content: '  摸 ' }, children: [] } as never,
      { type: 'at', attrs: { id: 'TARGET_ID' }, children: [] } as never,
    ],
    'BOT_ID',
  )
  assert.equal(stripped.length, 2)
  assert.equal(stripped[0].type, 'text')
  assert.equal(stripped[1].attrs.id, 'TARGET_ID')
})

test('Render real custom and complex templates if local templates repo exists', async () => {
  const templatesRoot = 'D:\\CODE\\Bots-and-Plugins\\petpet-templates\\templates'
  if (!fs.existsSync(templatesRoot)) {
    return
  }

  const fontMgr = new FontManager()
  fontMgr.scanDirectory(path.join(templatesRoot, 'fonts'))

  const pngA = await makeTestPng('#3366ff', 256, 256)
  const pngB = await makeTestPng('#ff6633', 256, 256)

  const cases: { id: string; mime: 'image/png' | 'image/gif' }[] = [
    { id: 'dlss5', mime: 'image/png' },
    { id: 'ganma', mime: 'image/png' },
    { id: 'hello', mime: 'image/gif' },
    { id: 'some', mime: 'image/png' },
    { id: 'pledge', mime: 'image/png' },
    { id: 'petpet', mime: 'image/gif' },
    { id: 'flick', mime: 'image/gif' },
    { id: 'mirage', mime: 'image/png' },
  ]

  for (const c of cases) {
    const dir = path.join(templatesRoot, c.id)
    if (!fs.existsSync(dir)) continue
    const tpl = loadTemplateFromDir(c.id, dir)
    assert.ok(tpl, `Failed to load template ${c.id}`)
    const res = await renderTemplate(tpl, {
      images: { from: pngA, to: pngB },
      texts: { to: '测试用户', from: '发起人' },
      gifMaxSize: 320,
    })
    assert.equal(res.mimeType, c.mime, `${c.id} mimeType mismatch`)
    assert.ok(res.buffer.length > 100, `${c.id} output buffer too small`)
    if (c.mime === 'image/png') {
      assert.equal(res.buffer.subarray(0, 4).toString('hex'), '89504e47', `${c.id} invalid PNG header`)
    } else {
      assert.ok(res.buffer.subarray(0, 6).toString('ascii').startsWith('GIF8'), `${c.id} invalid GIF header`)
    }
  }
})

test('extractTargetsFromSession preserves @mentions, images, quotes and duplicate-named args', () => {
  const session = {
    platform: 'onebot',
    selfId: 'BOT_ID',
    userId: '10001',
    author: { nick: '发起人' },
    elements: [
      { type: 'text', attrs: { content: 'pet 摸 ' }, children: [] },
      { type: 'at', attrs: { id: '20002', name: '张三' }, children: [] },
      { type: 'img', attrs: { src: 'https://example.com/a.png' }, children: [] },
    ],
    quote: {
      id: 'MSG_1',
      user: { id: '30003', nick: '被引用者' },
      elements: [{ type: 'img', attrs: { url: 'https://example.com/q.png' }, children: [] }],
    },
  } as never

  const res = extractTargetsFromSession(session, ['摸', '123456'])
  assert.equal(res.atTargets.length, 2)
  assert.equal(res.atTargets[0].id, '20002')
  assert.equal(res.atTargets[1].id, '123456')
  assert.deepEqual(res.imageUrls, ['https://example.com/a.png'])
  assert.deepEqual(res.quoteImageUrls, ['https://example.com/q.png'])
  assert.equal(res.quoteAuthorId, '30003')
  assert.deepEqual(res.extraTokens, ['摸'])
})

test('Filter pipeline covers swirl, bulge, swim, oil, halftone, pixelate, invert, gray', () => {
  const w = 48
  const h = 48
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = (i * 7) % 256
    data[i * 4 + 1] = (i * 13) % 256
    data[i * 4 + 2] = (i * 19) % 256
    data[i * 4 + 3] = 255
  }
  const out = applyFilterPipeline(
    data,
    w,
    h,
    [
      { type: 'swirl', degree: 45 },
      { type: 'bulge', radius: 20 },
      { type: 'swim', amplitude: 4 },
      { type: 'oil', radius: 2 },
      { type: 'halftone', size: 4 },
      { type: 'pixelate', size: 4 },
      { type: 'invert' },
      { type: 'gray' },
    ],
    { frameIndex: 0, totalFrames: 1, getImage: () => null },
  )
  assert.equal(out.length, data.length)
  assert.notDeepEqual(out, data)
})

test('renderTemplatePreviewGrid generates valid PNG buffer', async () => {
  const tmpCache = path.join(process.cwd(), '.tmp-test-cache')
  fs.rmSync(tmpCache, { recursive: true, force: true })
  try {
    const tpl = convertOldTemplate(
      'preview_demo',
      { type: 'IMG', alias: ['演示'], avatar: [{ type: 'TO', pos: [0, 0, 64, 64] }] },
      process.cwd(),
    )
    const buf = await renderTemplatePreviewGrid([tpl], tmpCache)
    assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47')
    assert.ok(buf.length > 500)
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true })
  }
})
