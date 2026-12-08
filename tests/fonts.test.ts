import { expect, test } from 'claude-code/testing'
import { findFonts, fontMemory, type FontHost } from '../hooks/core/fonts'
import { BUNDLED_KR, charsetPattern, isBundled, rankFonts, scriptsBeyond } from '../hooks/core/fonts.lib'

// Pure logic

const names = (text: string): string[] => scriptsBeyond(text).map((need) => need.script.name + ':' + need.chars.join(''))

test('scriptsBeyond names the scripts the bundled font lacks, in the order they appear, and asks nothing for Latin, Greek, Cyrillic, digits or punctuation', () => {
  expect(names('API server, naïve café: Ωμέγα, Привет, 123 € №')).toEqual([])
  expect(names('API 서버')).toEqual(['Hangul:서버'])
  expect(names('ไทย, 서버, ไทย, עברית')).toEqual(['Thai:ไทย', 'Hangul:서버', 'Hebrew:עברית'])
  expect(names('日本語のラベル')).toEqual(['Han:日本語', 'Hiragana:の', 'Katakana:ラベル'])
  // A script the list does not name still asks for a font.
  expect(names('ᏣᎳᎩ')).toEqual(['Other:ᏣᎳᎩ'])
})

test('scriptsBeyond gives CJK punctuation and fullwidth forms to the first CJK script of the text, or to Han alone, and keeps 16 characters a script', () => {
  expect(names('가、나。')).toEqual(['Hangul:가나、。'])
  expect(names('ไทย 「Ａ」')).toEqual(['Thai:ไทย', 'Han:「Ａ」'])
  const hangul = [...'가나다라마바사아자차카타파하거너더러머버']
  expect(scriptsBeyond(hangul.join(''))[0]?.chars).toEqual(hangul.slice(0, 16))
})

test('scriptsBeyond asks for the symbols the bundled font lacks and for emoji, apart from any script, and for no font for a space, a joiner or a variation selector', () => {
  expect(names('a → b ✓ │ 😀🚀 ✅ ∑')).toEqual(['Symbols:→✓│✅∑', 'Emoji:😀🚀'])
  expect(names('❤️ 👨‍👩 서버')).toEqual(['Symbols:❤', 'Emoji:👨👩', 'Hangul:서버'])
  expect(isBundled(0x2192)).toBe(false)
  expect([0x41, 0x3a9, 0x416, 0x20ac].map(isBundled)).toEqual([true, true, true, true])
})

test('charsetPattern asks fontconfig for the outline fonts that hold every character, by code point', () => {
  expect(charsetPattern(['한', 'あ', '中', '𠀀'])).toBe(':charset=d55c 3042 4e2d 20000:outline=true:color=false')
})

// An fc-list answer in FC_FORMAT, from fontconfig 2.15 on Ubuntu, for ":charset=d55c".
const LISTING = [
  '/usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf\tNanumMyeongjo\t80\t0',
  '/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf\tNanumGothic\t200\t0',
  '/usr/share/fonts/truetype/nanum/NanumGothic.ttf\tNanumGothic\t80\t0',
  '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc\tNoto Serif CJK KR\t80\t0',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc\tNoto Sans CJK KR\t200\t0',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc\tNoto Sans Mono CJK KR\t80\t0',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc\tNoto Sans CJK KR\t80\t0',
  '/usr/share/fonts/truetype/nanum/NanumPen.ttf\tNanum Pen Script\t80\t0',
  '/usr/share/fonts/woff/pretendard/Pretendard-Regular.woff\tPretendard\t80\t0',
  '/usr/share/fonts/opentype/pretendard/Pretendard-Regular.otf\tPretendard\t80\t0',
  '/usr/share/fonts/truetype/nanum/NanumGoth',
].join('\n')

test('rankFonts puts a regular, upright sans first, Noto Sans before any other family, and leaves out a WOFF and a line cut short', () => {
  expect(rankFonts(LISTING).map((font) => font.file)).toEqual([
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/nanum/NanumGothic.ttf',
    '/usr/share/fonts/opentype/pretendard/Pretendard-Regular.otf',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf',
    '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc',
    '/usr/share/fonts/truetype/nanum/NanumMyeongjo.ttf',
    '/usr/share/fonts/truetype/nanum/NanumPen.ttf',
  ])
  // The first five are plain; a serif, a monospaced and a handwritten face are odd.
  expect(rankFonts(LISTING).map((font) => font.isPlain)).toEqual([true, true, true, true, true, false, false, false])
  expect(rankFonts('/usr/share/fonts/opentype/freefont/FreeMono.otf\tFreeMono\t80\t0')).toEqual([{ file: '/usr/share/fonts/opentype/freefont/FreeMono.otf', isPlain: false }])
  expect(rankFonts('')).toEqual([])
})

// Through a fake host

const MIB = 1024 * 1024
const NOTO_CJK = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
const KR = '/plugin/' + BUNDLED_KR
const NO_FONTCONFIG = new Error('cc-modpack: $.process.run(fc-list) failed to start: ENOENT: Executable not found in $PATH: "fc-list"')

/**
 * A host with the files of `disk` (path to size in bytes) and a fontconfig
 * that answers each pattern from `fontconfig`, or is not installed when that
 * is null. calls: each fc-list pattern and each range read, in order.
 */
function fake(disk: Readonly<Record<string, number>>, fontconfig: ((pattern: string) => string) | null): { readonly $: FontHost; readonly calls: string[] } {
  const calls: string[] = []
  const $: FontHost = {
    process: {
      run: async (argv) => {
        // Every pattern ends the same way (charsetPattern); the calls and the answers go by the characters.
        const pattern = (argv.at(-1) ?? '').replace(':outline=true:color=false', '')
        calls.push('fc-list ' + pattern)
        if (fontconfig === null) throw NO_FONTCONFIG
        return { exitCode: 0, stdout: fontconfig(pattern), stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      },
    },
    fs: {
      stat: async (path) => {
        const size = disk[path]
        if (size === undefined) throw new Error('fs.stat ' + path + ' failed: ENOENT')
        return { kind: 'file', size }
      },
      read: async (path, options) => {
        const offset = options.offset ?? 0
        const length = Math.min(options.length ?? Infinity, (disk[path] ?? 0) - offset)
        calls.push('read ' + path + ' ' + offset + '+' + length)
        return { base64: new Uint8Array(length).toBase64() }
      },
    },
    plugin: { root: '/plugin' },
  }
  return { $, calls }
}

const sizes = (fonts: readonly Uint8Array[]): number[] => fonts.map((font) => font.length)

test("a font fontconfig names is read in ranges of 3 MiB, kept for the next picture, and serves every script it holds", async () => {
  const { $, calls } = fake({ [NOTO_CJK]: 7 * MIB + 5 }, () => NOTO_CJK + '\tNoto Sans CJK KR\t80\t0\n')
  const memory = fontMemory()
  const find = (text: string) => findFonts($, memory, text)
  expect(sizes(await find('<text>API 서버</text>'))).toEqual([7 * MIB + 5])
  expect(calls).toEqual(['fc-list :charset=c11c bc84', 'read ' + NOTO_CJK + ' 0+' + 3 * MIB, 'read ' + NOTO_CJK + ' ' + 3 * MIB + '+' + 3 * MIB, 'read ' + NOTO_CJK + ' ' + 6 * MIB + '+' + (MIB + 5)])
  // Korean again, then Korean with Japanese: the font is kept, and it is on Han's own list, so nothing is asked or read.
  calls.length = 0
  expect(sizes(await find('서버'))).toEqual([7 * MIB + 5])
  expect(sizes(await find('서버 日本'))).toEqual([7 * MIB + 5])
  expect(calls).toEqual([])
})

test('text in the bundled scripts asks the system nothing', async () => {
  const { $, calls } = fake({}, () => '')
  expect(await findFonts($, fontMemory(), '<text>API server: Ωμέγα</text>')).toEqual([])
  expect(calls).toEqual([])
})

test('where no font holds all the characters of a script, fontconfig is asked for the first alone, and its best three are tried in turn', async () => {
  const thai = '/usr/share/fonts/truetype/tlwg/Loma.ttf'
  const { $, calls } = fake({ [thai]: 100 }, (pattern) => (pattern === ':charset=e44' ? '/gone/A.ttf\tA Sans\t80\t0\n' + thai + '\tLoma\t80\t0\n' : ''))
  expect(sizes(await findFonts($, fontMemory(), 'ไทย'))).toEqual([100])
  expect(calls).toEqual(['fc-list :charset=e44 e17 e22', 'fc-list :charset=e44', 'read ' + thai + ' 0+100'])
})

test('symbols seldom share a font: each is asked for alone, and a font taken before serves the ones it holds', async () => {
  const dejavu = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
  const symbols = '/usr/share/fonts/truetype/noto/NotoSansSymbols2-Regular.ttf'
  const line = (path: string, family: string): string => path + '\t' + family + '\t80\t0\n'
  const holds: Readonly<Record<string, string>> = {
    // The one font that holds all four is monospaced, so it is the last choice.
    ':charset=2192 2713 2318 23fb': line('/usr/share/fonts/opentype/freefont/FreeMono.otf', 'FreeMono'),
    ':charset=2192': line(dejavu, 'DejaVu Sans'),
    ':charset=2713': line(symbols, 'Noto Sans Symbols2') + line(dejavu, 'DejaVu Sans'),
    ':charset=2318': line(symbols, 'Noto Sans Symbols2'),
  }
  const { $, calls } = fake({ [dejavu]: 700, [symbols]: 600 }, (pattern) => holds[pattern] ?? '')
  expect(sizes(await findFonts($, fontMemory(), 'a → b ✓ ⌘ ⏻'))).toEqual([700, 600])
  expect(calls).toEqual([
    'fc-list :charset=2192 2713 2318 23fb',
    'fc-list :charset=2192',
    'read ' + dejavu + ' 0+700',
    'fc-list :charset=2713',
    'fc-list :charset=2318',
    'read ' + symbols + ' 0+600',
    'fc-list :charset=23fb',
  ])
})

test('without fontconfig the known paths are tried, fontconfig is not asked again, and each script gets its own font', async () => {
  const korean = '/System/Library/Fonts/AppleSDGothicNeo.ttc'
  const thai = '/System/Library/Fonts/Supplemental/Thonburi.ttc'
  const { $, calls } = fake({ [korean]: 300, [thai]: 200, [KR]: 400 }, null)
  const memory = fontMemory()
  expect(sizes(await findFonts($, memory, '서버 ไทย'))).toEqual([300, 200])
  expect(sizes(await findFonts($, memory, 'ไทย'))).toEqual([200])
  expect(calls).toEqual(['fc-list :charset=c11c bc84', 'read ' + korean + ' 0+300', 'read ' + thai + ' 0+200'])
})

test('where the system has no font, Hangul, kana and Han get the bundled Noto Sans KR, read in two ranges, and any other script gets none', async () => {
  const size = 4_644_748
  const { $, calls } = fake({ [KR]: size }, () => '')
  expect(sizes(await findFonts($, fontMemory(), '서버 日本語の ไทย'))).toEqual([size])
  expect(calls.filter((call) => call.startsWith('read'))).toEqual(['read ' + KR + ' 0+' + 3 * MIB, 'read ' + KR + ' ' + 3 * MIB + '+' + (size - 3 * MIB)])
})

test('a font file over 32 MiB is passed over for the next one', async () => {
  const big = '/System/Library/Fonts/PingFang.ttc'
  const next = '/System/Library/Fonts/Hiragino Sans GB.ttc'
  const { $, calls } = fake({ [big]: 32 * MIB + 1, [next]: 500 }, null)
  expect(sizes(await findFonts($, fontMemory(), '中文'))).toEqual([500])
  expect(calls.filter((call) => call.startsWith('read'))).toEqual(['read ' + next + ' 0+500'])
})

test('a host that fails every call leaves no font, and the finder never rejects', async () => {
  const $: FontHost = {
    process: { run: async () => Promise.reject(new Error('timed out')) },
    fs: { stat: async () => Promise.reject(new Error('EACCES')), read: async () => Promise.reject(new Error('EACCES')) },
    plugin: { root: '/plugin' },
  }
  expect(await findFonts($, fontMemory(), '서버 ไทย עברית')).toEqual([])
})
