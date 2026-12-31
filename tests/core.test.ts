import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { isOpenIdLike, sanitizeDisplayName } from '../src/bot/avatar-resolver'
import {
  extractTargetsFromSession,
  parseSessionForPet,
  parseTextOption,
  sanitizeTemplateToken,
  stripLeadingBotMention,
} from '../src/bot/parser'
import { decodeImageFrames, encodeGifFrames } from '../src/core/codec'
import { applyFilterPipeline } from '../src/core/filters'
import { inspectTemplateRequirements } from '../src/core/inspect'
import { evaluateLength } from '../src/core/length'
import { convertOldTemplate, loadTemplateFromDir } from '../src/core/old-converter'
import { renderTemplate } from '../src/core/renderer'
import { expandTextTemplate, layoutTextElement, normalizeTextAlign, normalizeTextBaseline } from '../src/core/text'
import { FontManager } from '../src/service/font-manager'
import { buildTemplateListHtml, formatTemplateListText, renderTemplatePreviewGrid } from '../src/service/preview'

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

test('HSB filter supports hue, saturation, brightness and frame array parameters', () => {
  // Pure red pixel (255, 0, 0)
  const red = new Uint8ClampedArray([255, 0, 0, 255])
  const hueShift = [0, 1 / 3, 2 / 3]

  const frame0 = applyFilterPipeline(
    red,
    1,
    1,
    [{ type: 'HSB', hue: hueShift }],
    { frameIndex: 0, totalFrames: 3, getImage: () => null },
  )
  assert.deepEqual(Array.from(frame0), [255, 0, 0, 255])

  // +1/3 hue shift turns red into green
  const frame1 = applyFilterPipeline(
    red,
    1,
    1,
    [{ type: 'HSB', hue: hueShift }],
    { frameIndex: 1, totalFrames: 3, getImage: () => null },
  )
  assert.deepEqual(Array.from(frame1), [0, 255, 0, 255])

  // +2/3 hue shift turns red into blue
  const frame2 = applyFilterPipeline(
    red,
    1,
    1,
    [{ type: 'HSB', hue: hueShift }],
    { frameIndex: 2, totalFrames: 3, getImage: () => null },
  )
  assert.deepEqual(Array.from(frame2), [0, 0, 255, 255])

  // Negative hue shift & saturation/brightness full names
  const neg = applyFilterPipeline(
    red,
    1,
    1,
    [{ type: 'hsb', hue: -4 / 3, saturation: 0, brightness: 0 }],
    { frameIndex: 0, totalFrames: 1, getImage: () => null },
  )
  assert.deepEqual(Array.from(neg), [0, 0, 255, 255])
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

test('QQ img tag sanitization, nested elements extraction, and -t text option parsing', () => {
  const qqImgUrl =
    'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhT9jhiCupBS9u-OpGE03kZiCQylcxiz3glg&spec=0'
  assert.equal(sanitizeTemplateToken(`誓死效忠<img width="281" height="281" src="${qqImgUrl}"/>`), '誓死效忠')

  const nestedSession = {
    platform: 'qq',
    selfId: 'BOT_ID',
    userId: 'USER_1',
    author: { nick: 'Alice' },
    elements: [
      {
        type: 'p',
        attrs: {},
        children: [
          { type: 'img', attrs: { src: qqImgUrl }, children: [] },
          { type: 'text', attrs: { content: '誓死效忠' }, children: [] },
        ],
      },
    ],
  } as never

  const targets = extractTargetsFromSession(nestedSession, [`<img src="${qqImgUrl}"/>`, qqImgUrl, '自定义'])
  assert.deepEqual(targets.imageUrls, [qqImgUrl])
  assert.deepEqual(targets.extraTokens, ['自定义'])
  assert.equal(targets.rawExtraText, '自定义')

  const parsed = parseSessionForPet(nestedSession, {
    hasTemplate: (t) => t === '誓死效忠',
  })
  assert.ok(parsed)
  assert.equal(parsed.templateToken, '誓死效忠')
  assert.deepEqual(parsed.imageUrls, [qqImgUrl])

  assert.deepEqual(parseTextOption('"宝宝"'), {
    tokens: ['宝宝'],
    raw: '宝宝',
  })
  assert.deepEqual(parseTextOption('“好消息! 好消息!”'), {
    tokens: ['好消息! 好消息!'],
    raw: '好消息! 好消息!',
  })
  assert.deepEqual(parseTextOption('"张三|不知道|算了"'), {
    tokens: ['张三', '不知道', '算了'],
    raw: '张三 不知道 算了',
  })
  assert.deepEqual(parseTextOption(`自定义文本<img width="281" height="281" src="${qqImgUrl}"/>`), {
    tokens: ['自定义文本'],
    raw: '自定义文本',
  })

  const prefixParsed = parseSessionForPet(
    {
      platform: 'qq',
      selfId: 'BOT_ID',
      userId: 'USER_1',
      elements: [{ type: 'text', attrs: { content: '誓死效忠张三' }, children: [] }],
    } as never,
    {
      hasTemplate: (t) => t === '誓死效忠',
      matchTemplatePrefix: (input) =>
        input.startsWith('誓死效忠') ? { templateId: 'pledge', rest: input.slice('誓死效忠'.length).trim() } : undefined,
    },
  )
  assert.ok(prefixParsed)
  assert.equal(prefixParsed.templateToken, 'pledge')
  assert.deepEqual(prefixParsed.extraTokens, ['张三'])
})

test('Text layout zoom scaling, baseline/align aliases, and text element height vars', async () => {
  assert.equal(normalizeTextBaseline('center'), 'middle')
  assert.equal(normalizeTextBaseline(undefined), 'top')
  assert.equal(normalizeTextAlign('middle'), 'center')

  const c = createCanvas(1, 1)
  const ctx = c.getContext('2d')
  const zoomed = layoutTextElement(ctx, {
    text: '誓死效忠宝宝',
    maxWidth: 666,
    fontFamily: 'MiSans',
    fontFallbackChain: 'sans-serif',
    size: 32,
    minSize: 32,
    maxSize: 96,
    wrap: 'zoom',
    style: 'plain',
  })
  assert.ok(zoomed.fontSize > 32 && zoomed.fontSize <= 96, `Expected zoomed fontSize > 32, got ${zoomed.fontSize}`)

  const png = await makeTestPng('#3366ff', 200, 200)
  const res = await renderTemplate(
    {
      id: 'ask_like',
      basePath: process.cwd(),
      type: 'image',
      metadata: {},
      elements: [
        { type: 'image', key: 'to', coords: [0, 'head_height + 16px', '100cw', '100ch'] },
        { type: 'text', id: 'head', text: '让${to}告诉你吧', coords: [8, 8], size: 40, color: '#191919' },
        {
          type: 'text',
          id: 'foot',
          text: '啊这，ta说不知道',
          wrap: 'break',
          coords: [8, 'head_height + to_height + 24px', 'to_width - 16px'],
          size: 40,
          color: '#191919',
        },
      ],
      canvas: {
        width: 'to_width',
        height: 'head_height + to_height + foot_height + 32px',
        color: '#ffffff',
      },
      delay: 65,
    },
    {
      images: { to: png },
      texts: { to: '测试' },
    },
  )
  // PNG IHDR width/height are at bytes 16..24
  const outW = res.buffer.readUInt32BE(16)
  const outH = res.buffer.readUInt32BE(20)
  assert.equal(outW, 200)
  assert.ok(outH >= 320, `Expected canvas height >= 320 with head_height + foot_height, got ${outH}`)

  // Negative end (-1) should keep element visible through the last frame
  const negEndRes = await renderTemplate(
    {
      id: 'neg_end_gif',
      basePath: process.cwd(),
      type: 'gif',
      metadata: {},
      elements: [
        {
          type: 'text',
          text: 'VISIBLE',
          coords: [10, 10],
          size: 24,
          color: '#ff0000',
          angle: 15,
          origin: 'center center',
          start: 0,
          end: -1,
        },
      ],
      canvas: { width: 120, height: 60, color: '#ffffff', length: 2 },
      delay: 65,
    },
    { images: {}, texts: {} },
  )
  assert.ok(negEndRes.buffer.subarray(0, 6).toString('ascii').startsWith('GIF8'))
  assert.ok(negEndRes.buffer.length > 200)
})

test('inspectTemplateRequirements detects image counts and text acceptance', () => {
  const zeroImgNoUserText = inspectTemplateRequirements({
    id: 'only_sender',
    basePath: process.cwd(),
    type: 'image',
    metadata: {},
    elements: [
      { type: 'image', key: 'from', coords: [0, 0, 100, 100] },
      { type: 'image', key: 'bot', coords: [100, 0, 100, 100] },
      { type: 'text', text: '发送者：$from，目标：$to，转义：\\$0', coords: [10, 10] },
    ],
    canvas: { width: 200, height: 100 },
    delay: 0,
  })
  assert.equal(zeroImgNoUserText.imageCount, 0)
  assert.equal(zeroImgNoUserText.usesSenderAvatar, true)
  assert.equal(zeroImgNoUserText.usesBotAvatar, true)
  assert.equal(zeroImgNoUserText.acceptsText, false)

  const oneImgRawText = inspectTemplateRequirements({
    id: 'raw_text',
    basePath: process.cwd(),
    type: 'image',
    metadata: {},
    elements: [
      { type: 'image', key: 'to', coords: [0, 0, 100, 100] },
      { type: 'text', text: '好消息：${raw:-默认内容}', coords: [10, 10] },
    ],
    canvas: { width: 100, height: 100 },
    delay: 0,
  })
  assert.equal(oneImgRawText.imageCount, 1)
  assert.equal(oneImgRawText.acceptsText, true)
  assert.equal(oneImgRawText.acceptsRawText, true)
  assert.equal(oneImgRawText.textSlotCount, 1)

  const multiImgMultiText = inspectTemplateRequirements({
    id: 'two_imgs',
    basePath: process.cwd(),
    type: 'gif',
    metadata: {},
    elements: [
      { type: 'image', key: ['0', '1'], coords: [0, 0, 50, 50] },
      { type: 'text', text: ['${0:-甲}', '${1:-乙}'], coords: [10, 10] },
    ],
    canvas: { width: 100, height: 100, length: 2 },
    delay: 60,
  })
  assert.equal(multiImgMultiText.imageCount, 2)
  assert.equal(multiImgMultiText.acceptsText, true)
  assert.equal(multiImgMultiText.textSlotCount, 2)
})

test('formatTemplateListText prepends optional repository header', () => {
  const pages = formatTemplateListText(
    [
      {
        id: 'pet',
        basePath: process.cwd(),
        type: 'gif',
        metadata: { alias: ['摸', '摸摸'] },
        elements: [],
        canvas: {},
        delay: 50,
      },
    ],
    undefined,
    '仓库模式：远程',
  )
  assert.equal(pages.length, 1)
  assert.ok(pages[0].startsWith('仓库模式：远程\n共 1 个模板：\n\n模板范围 P:'))
  assert.ok(pages[0].includes('> pet'))
  assert.ok(pages[0].includes('摸, 摸摸'))
})

test('buildTemplateListHtml renders escaped template cards and repo badge', () => {
  const html = buildTemplateListHtml(
    [
      {
        id: 'pet<script>',
        basePath: process.cwd(),
        type: 'gif',
        metadata: { alias: ['摸&揉'] },
        elements: [],
        canvas: {},
        delay: 50,
      },
    ],
    {
      mode: 'hybrid',
      autoUpdate: true,
      repositoryUrls: ['https://example.com/repo/'],
      dataDir: 'data/petpet-reko',
      extraTemplateDirs: ['extra'],
      dataDirTemplatesCount: 0,
      extraDirTemplatesCount: 1,
    },
    new Set(['pet<script>']),
  )
  assert.ok(html.includes('混合模式（远程 + 本地）'))
  assert.ok(html.includes('pet&lt;script&gt;'))
  assert.ok(html.includes('摸&amp;揉'))
  assert.ok(!html.includes('<script>'))
  assert.ok(html.includes('GIF'))
  assert.ok(html.includes('已禁用'))
})

test('Symmetry [x1,y1,x2,y2] crop, pre-crop cw/ch, and rendered element width/height vars', async () => {
  // Quadrants: TL=red, TR=green, BL=blue, BR=yellow on 200x140 image
  const c = createCanvas(200, 140)
  const g = c.getContext('2d')
  g.fillStyle = '#ff0000'
  g.fillRect(0, 0, 100, 70)
  g.fillStyle = '#00ff00'
  g.fillRect(100, 0, 100, 70)
  g.fillStyle = '#0000ff'
  g.fillRect(0, 70, 100, 70)
  g.fillStyle = '#ffff00'
  g.fillRect(100, 70, 100, 70)
  const quadPng = await c.encode('png')

  // Same structure as down_symmetry / center_symmetry
  const downSym = convertOldTemplate(
    'down_symmetry',
    {
      type: 'IMG',
      avatar: [
        { type: 'TO', pos: [0, 'height/2', 'width', 'height/2'], crop: [0, 50, 100, 100], cropType: 'PERCENT' },
        { type: 'TO', pos: [0, 0, 'width', 'height/2'], crop: [0, 50, 100, 100], cropType: 'PERCENT', style: ['FLIP'] },
      ],
      background: { size: ['avatar0Width', 'avatar0Height*2'] },
    },
    process.cwd(),
  )
  const res = await renderTemplate(downSym, { images: { to: quadPng }, texts: {} })
  assert.equal(res.width, 200)
  assert.equal(res.height, 140)
  const decoded = await decodeImageFrames(res.buffer)
  // Top-left pixel should come from bottom-left quadrant flipped (blue, not red and not transparent)
  const tlOff = (10 * 200 + 10) * 4
  assert.ok(decoded[0].data[tlOff + 2] > 200 && decoded[0].data[tlOff] < 30)
  assert.equal(decoded[0].data[tlOff + 3], 255)
})

test('Aspect-ratio auto-height when h evaluates to 0, leading null P4A coords, and [0,0,0,0] hidden frames', async () => {
  const rectPng = await makeTestPng('#336699', 200, 100)

  // no_response style: w=400, h evaluates to ~0 -> auto proportional h = 400 * (100/200) = 200
  const noRespRes = await renderTemplate(
    {
      id: 'no_response_like',
      basePath: process.cwd(),
      type: 'image',
      metadata: {},
      elements: [
        {
          type: 'image',
          id: 'avatar',
          key: 'to',
          coords: [0, 50, 400, '100cw / 1050px / 100ch'],
          filter: [{ type: 'gray' }],
        },
      ],
      canvas: { width: 400, height: '50px + avatar_height', color: '#ffffff' },
      delay: 65,
    },
    { images: { to: rectPng }, texts: {} },
  )
  assert.equal(noRespRes.width, 400)
  assert.equal(noRespRes.height, 250)

  // Leading null in per-frame coords & [0,0,0,0] should leave frame 0 completely transparent
  const gifRes = await renderTemplate(
    {
      id: 'leading_null_coords',
      basePath: process.cwd(),
      type: 'gif',
      metadata: {},
      elements: [
        {
          type: 'image',
          key: 'to',
          crop: [[['50%', 0], [0, '100%'], ['100%', '100%']]],
          coords: [
            null,
            [[10, 10], [10, 90], [90, 90], [90, 10], [0, 0]],
          ],
        },
        {
          type: 'image',
          key: 'to',
          coords: [
            [0, 0, 0, 0],
            [20, 20, 40, 40],
          ],
        },
      ],
      canvas: { width: 100, height: 100, length: 2 },
      delay: 50,
    },
    { images: { to: rectPng }, texts: {} },
  )
  assert.equal(gifRes.frameCount, 2)
  const frames = await decodeImageFrames(gifRes.buffer)
  // Frame 0 must have zero opaque pixels
  let frame0Opaque = 0
  for (let i = 3; i < frames[0].data.length; i += 4) {
    if (frames[0].data[i] > 0) frame0Opaque++
  }
  assert.equal(frame0Opaque, 0)
})

test('Frame length inference with element start offset and IMG reverse template with animated GIF input', async () => {
  const redFrame = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4), delayMs: 50 }
  const blueFrame = { width: 32, height: 32, data: new Uint8ClampedArray(32 * 32 * 4), delayMs: 50 }
  for (let i = 0; i < 32 * 32; i++) {
    redFrame.data[i * 4] = 255
    redFrame.data[i * 4 + 3] = 255
    blueFrame.data[i * 4 + 2] = 255
    blueFrame.data[i * 4 + 3] = 255
  }
  const twoFrameGif = encodeGifFrames([redFrame, blueFrame]).buffer

  // reverse template (type: IMG, reverse: true) receiving 2-frame GIF should output reversed 2-frame GIF
  const revTpl = convertOldTemplate(
    'reverse',
    {
      type: 'IMG',
      avatar: [{ type: 'TO', pos: [0, 0, 'width', 'height'] }],
      background: { size: ['avatar0Width', 'avatar0Height'] },
      reverse: true,
    },
    process.cwd(),
  )
  const revRes = await renderTemplate(revTpl, { images: { to: twoFrameGif }, texts: {} })
  assert.equal(revRes.mimeType, 'image/gif')
  assert.equal(revRes.frameCount, 2)
  const revDecoded = await decodeImageFrames(revRes.buffer)
  // Frame 0 should now be blue, Frame 1 should be red
  assert.ok(revDecoded[0].data[2] > 200 && revDecoded[0].data[0] < 50)
  assert.ok(revDecoded[1].data[0] > 200 && revDecoded[1].data[2] < 50)

  // flush-like start offset frame count inference: start=3 + 4 coords = 7 frames
  const flushLike = await renderTemplate(
    {
      id: 'flush_like',
      basePath: process.cwd(),
      type: 'gif',
      metadata: {},
      elements: [
        { type: 'image', key: 'to', coords: [[0, 0, 32, 32], [0, 0, 32, 32], [0, 0, 32, 32]], end: 2 },
        {
          type: 'image',
          key: 'to',
          coords: [[0, 0, 32, 32], [0, 0, 32, 32], [0, 0, 32, 32], [0, 0, 32, 32]],
          start: 3,
        },
      ],
      canvas: { width: 32, height: 32 },
      delay: 50,
    },
    { images: { to: twoFrameGif }, texts: {} },
  )
  assert.equal(flushLike.frameCount, 7)
})

test('Text bottom positioning uses text cw/ch and inspectTemplateRequirements detects mirage filter key', async () => {
  // bible-like bottom text: y = 100vh - 100ch should render near bottom, leaving top area black
  const blackImg = await makeTestPng('#222222', 120, 80)
  const bibleLike = convertOldTemplate(
    'bible_like',
    {
      type: 'IMG',
      avatar: [{ type: 'TO', pos: [0, 0, 'width', 'height'], style: ['GRAY'] }],
      text: [
        {
          text: '$txt1[CLASSIC]',
          size: 28,
          color: '#ff0000',
          pos: [0, 0, 120],
          align: 'CENTER',
          wrap: 'ZOOM',
          position: ['CENTER', 'BOTTOM'],
          greedy: true,
        },
      ],
      background: { color: '#000000', size: ['avatar0Width', 'avatar0Height + text0Height * 1.4 + 12'] },
    },
    process.cwd(),
  )
  const res = await renderTemplate(bibleLike, { images: { to: blackImg }, texts: { raw: 'CLASSIC' } })
  assert.equal(res.width, 120)
  assert.equal(res.height, 141)
  const frames = await decodeImageFrames(res.buffer)
  if (GlobalFonts.families.length > 0) {
    // Find average y of red text pixels (R - B > 100)
    let sumY = 0
    let cnt = 0
    for (let y = 0; y < frames[0].height; y++) {
      for (let x = 0; x < frames[0].width; x++) {
        const idx = (y * frames[0].width + x) * 4
        if (frames[0].data[idx] - frames[0].data[idx + 2] > 100) {
          sumY += y
          cnt++
        }
      }
    }
    assert.ok(cnt > 0, 'Expected red text pixels to be drawn')
    assert.ok(sumY / cnt > 80, `Expected bottom text below avatar (y > 80), got avg y=${sumY / cnt}`)
  }

  // Mirage filter key inspection
  const mirageReq = inspectTemplateRequirements({
    id: 'mirage',
    basePath: process.cwd(),
    type: 'image',
    metadata: {},
    elements: [{ type: 'image', key: 'to', coords: [0, 0, '100cw', '100ch'], filter: [{ type: 'mirage', key: 'from' }] }],
    canvas: { width: 'to_width', height: 'to_height' },
    delay: 65,
  })
  assert.equal(mirageReq.imageCount, 1)
  assert.equal(mirageReq.usesSenderAvatar, true)
})
