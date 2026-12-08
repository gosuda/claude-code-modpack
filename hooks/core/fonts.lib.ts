// Which scripts, symbols and emoji a picture needs a font for beyond the bundled Noto Sans, how
// fontconfig is asked for one, and where a system keeps one when fontconfig
// gives none. Pure: fonts.ts asks the system and reads the files.

/** The bundled Noto Sans KR, under the plugin root: Hangul, kana and the Han characters Korean uses. */
export const BUNDLED_KR = 'hooks/vendor/font/NotoSansKR-Regular.otf'

const MAC = '/System/Library/Fonts/'
const MAC_MORE = '/System/Library/Fonts/Supplemental/'
const WINDOWS = 'C:\\Windows\\Fonts\\'
// On macOS, one font that holds most scripts, for where a script's own font is not found.
const ARIAL_UNICODE = [MAC_MORE + 'Arial Unicode.ttf', '/Library/Fonts/Arial Unicode.ttf']
// Where Debian, Arch and Fedora put Noto Sans CJK and Noto's font for one script.
const NOTO_CJK = ['/usr/share/fonts/opentype/noto/', '/usr/share/fonts/noto-cjk/', '/usr/share/fonts/google-noto-cjk/'].map((folder) => folder + 'NotoSansCJK-Regular.ttc')
const notoFile = (file: string): string[] => ['/usr/share/fonts/truetype/noto/', '/usr/share/fonts/noto/', '/usr/share/fonts/google-noto/'].map((folder) => folder + file)
const noto = (name: string): string[] => notoFile('NotoSans' + name + '-Regular.ttf')

/**
 * A script the bundled Noto Sans cannot draw. files: the font files that can,
 * for a system where fontconfig gives none, most wanted first; a path that
 * exists on no system at hand is passed over. BUNDLED_KR is under the plugin
 * root, every other path is absolute.
 */
export type Script = { readonly name: string; readonly files: readonly string[] }

const script = (name: string, mac: readonly string[], windows: readonly string[]): Script => ({
  name,
  files: [...noto(name), ...mac, ...ARIAL_UNICODE, ...windows.map((file) => WINDOWS + file)],
})

// Named as Unicode names the script, which a regular expression's \p{sc=} takes.
const SCRIPTS: readonly Script[] = [
  { name: 'Hangul', files: [...NOTO_CJK, MAC + 'AppleSDGothicNeo.ttc', ...ARIAL_UNICODE, WINDOWS + 'malgun.ttf', BUNDLED_KR] },
  { name: 'Hiragana', files: [...NOTO_CJK, MAC + 'ヒラギノ角ゴシック W3.ttc', ...ARIAL_UNICODE, WINDOWS + 'YuGothR.ttc', WINDOWS + 'msgothic.ttc', BUNDLED_KR] },
  { name: 'Katakana', files: [...NOTO_CJK, MAC + 'ヒラギノ角ゴシック W3.ttc', ...ARIAL_UNICODE, WINDOWS + 'YuGothR.ttc', WINDOWS + 'msgothic.ttc', BUNDLED_KR] },
  {
    name: 'Han',
    files: [...NOTO_CJK, MAC + 'PingFang.ttc', MAC + 'Hiragino Sans GB.ttc', MAC + 'STHeiti Light.ttc', ...ARIAL_UNICODE, WINDOWS + 'msyh.ttc', WINDOWS + 'msjh.ttc', WINDOWS + 'simsun.ttc', BUNDLED_KR],
  },
  script('Thai', [MAC_MORE + 'Thonburi.ttc', MAC + 'Thonburi.ttc'], ['LeelawUI.ttf', 'tahoma.ttf']),
  script('Arabic', [MAC + 'SFArabic.ttf', MAC + 'GeezaPro.ttc'], ['segoeui.ttf', 'tahoma.ttf']),
  script('Hebrew', [MAC + 'SFHebrew.ttf', MAC + 'ArialHB.ttc'], ['segoeui.ttf', 'arial.ttf']),
  script('Devanagari', [MAC + 'Kohinoor.ttc', MAC_MORE + 'Devanagari Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Bengali', [MAC + 'KohinoorBangla.ttc', MAC_MORE + 'Bangla Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Tamil', [MAC_MORE + 'Tamil Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Telugu', [MAC + 'KohinoorTelugu.ttc', MAC_MORE + 'Telugu Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Kannada', [MAC_MORE + 'Kannada Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Malayalam', [MAC_MORE + 'Malayalam Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Gujarati', [MAC + 'KohinoorGujarati.ttc', MAC_MORE + 'Gujarati Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Gurmukhi', [MAC_MORE + 'Gurmukhi Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Sinhala', [MAC_MORE + 'Sinhala Sangam MN.ttc'], ['Nirmala.ttf', 'Nirmala.ttc']),
  script('Khmer', [MAC_MORE + 'Khmer Sangam MN.ttf'], ['LeelawUI.ttf']),
  script('Lao', [MAC_MORE + 'Lao Sangam MN.ttf'], ['LeelawUI.ttf']),
  script('Myanmar', [MAC_MORE + 'Myanmar Sangam MN.ttc'], ['mmrtext.ttf']),
  script('Armenian', [MAC + 'SFArmenian.ttf'], ['sylfaen.ttf', 'segoeui.ttf']),
  script('Georgian', [MAC + 'SFGeorgian.ttf'], ['sylfaen.ttf', 'segoeui.ttf']),
  script('Ethiopic', [MAC_MORE + 'Kefa.ttc'], ['ebrima.ttf']),
]
// Symbols and emoji belong to no script. Only an outline font draws: resvg 2.6.2 draws no colour or bitmap glyph.
const DEJAVU = ['/usr/share/fonts/truetype/dejavu/', '/usr/share/fonts/dejavu/', '/usr/share/fonts/TTF/', '/usr/share/fonts/dejavu-sans-fonts/'].map((folder) => folder + 'DejaVuSans.ttf')
const SYMBOLS: Script = { name: 'Symbols', files: [...DEJAVU, ...noto('Symbols2'), MAC + 'Apple Symbols.ttf', ...ARIAL_UNICODE, WINDOWS + 'seguisym.ttf', WINDOWS + 'segoeui.ttf'] }
const EMOJI: Script = {
  name: 'Emoji',
  files: [...notoFile('NotoEmoji-Regular.ttf'), ...DEJAVU, MAC + 'Apple Symbols.ttf', WINDOWS + 'seguiemj.ttf', WINDOWS + 'seguisym.ttf'],
}
/** A letter of a script the list above does not name: fontconfig finds its font, or the fonts that hold most scripts do. */
const OTHER: Script = { name: 'Other', files: [...ARIAL_UNICODE, WINDOWS + 'segoeui.ttf', WINDOWS + 'seguisym.ttf'] }

/** The needs whose characters seldom share one font, so fontconfig is asked for them one character at a time. */
export const MIXED: ReadonlySet<string> = new Set([SYMBOLS.name, EMOJI.name, OTHER.name])

const TESTS: readonly { readonly script: Script; readonly has: RegExp }[] = SCRIPTS.map((entry) => ({ script: entry, has: new RegExp('\\p{sc=' + entry.name + '}', 'u') }))
const CJK = ['Hangul', 'Hiragana', 'Katakana', 'Han']
const CHARS_ASKED = 16

// The characters of the bundled NotoSans-Regular.ttf, as fontconfig 2.17 reads its table
// (fc-query -f '%{charset}'): Latin, Greek and Cyrillic, with no arrow, no check mark and no box-drawing character.
const BUNDLED: readonly (readonly [number, number])[] = (
  '20-7e a0-377 37a-37f 384-38a 38c 38e-3a1 3a3-3e1 3f0-52f 1ab0-1ac0 1c80-1c88 1d00-1df9 1dfb-1f15 1f18-1f1d 1f20-1f45 1f48-1f4d 1f50-1f57 1f59 1f5b 1f5d ' +
  '1f5f-1f7d 1f80-1fb4 1fb6-1fc4 1fc6-1fd3 1fd6-1fdb 1fdd-1fef 1ff2-1ff4 1ff6-1ffe 2000-2064 2066-2071 2074-208e 2090-209c 20a0-20bf 20f0 2100-215f 2184 2189 25cc ' +
  '2c60-2c7f 2de0-2e52 a640-a69f a700-a7bf a7c2-a7ca a7f5-a7ff a92e ab30-ab6b fb00-fb06 fe00 fe20-fe2f feff fffc-fffd'
)
  .split(' ')
  .map((range) => {
    const [low = '', high = low] = range.split('-')
    return [parseInt(low, 16), parseInt(high, 16)] as const
  })

/** Whether the bundled Noto Sans holds the character. */
export function isBundled(code: number): boolean {
  return BUNDLED.some(([low, high]) => code >= low && code <= high)
}

// Asks for no font: a control or format character, a space, an unassigned or private-use code point, and a mark that takes its script from the letter before it.
const NO_GLYPH = /[\p{C}\p{Z}\p{sc=Inherited}]/u
const NO_SCRIPT = /\p{sc=Common}/u
const PICTOGRAPH = /\p{Extended_Pictographic}/u

/** CJK punctuation and the fullwidth forms: a CJK font draws them, whichever script the text is in. */
function isCjkShared(code: number): boolean {
  return (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)
}

/** A script in a text, or its symbols or emoji, with up to 16 of the characters that the text holds. */
export type Need = { readonly script: Script; readonly chars: readonly string[] }

/**
 * What in `text` needs a font of its own, in the order it first appears: each
 * script the bundled Noto Sans does not hold, the symbols it does not hold
 * (arrows, check marks, mathematical signs, box-drawing characters) and emoji.
 * CJK punctuation goes with the first CJK script of the text, or asks for a
 * Han font alone.
 */
export function scriptsBeyond(text: string): Need[] {
  const needs = new Map<Script, string[]>()
  const shared: string[] = []
  const seen = new Set<string>()
  const add = (to: Script, char: string): void => {
    const chars = needs.get(to) ?? []
    if (chars.length < CHARS_ASKED) chars.push(char)
    needs.set(to, chars)
  }
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x7f || seen.has(char)) continue
    seen.add(char)
    if (isBundled(code) || NO_GLYPH.test(char)) continue
    if (isCjkShared(code)) shared.push(char)
    else if (PICTOGRAPH.test(char) && code >= 0x1f000) add(EMOJI, char)
    else if (NO_SCRIPT.test(char)) add(SYMBOLS, char)
    else add(TESTS.find((entry) => entry.has.test(char))?.script ?? OTHER, char)
  }
  if (shared.length > 0) {
    const cjk = [...needs.keys()].find((entry) => CJK.includes(entry.name)) ?? SCRIPTS.find((entry) => entry.name === 'Han') ?? OTHER
    for (const char of shared) add(cjk, char)
  }
  return [...needs].map(([entry, chars]) => ({ script: entry, chars }))
}

/** What fc-list prints for each font: its file, first family name, weight and slant. */
export const FC_FORMAT = '%{file}\\t%{family[0]}\\t%{weight}\\t%{slant}\\n'

/** The fontconfig pattern of the outline fonts that hold every one of the characters. A bitmap or colour font is left out: resvg 2.6.2 draws neither. */
export function charsetPattern(chars: readonly string[]): string {
  return ':charset=' + chars.map((char) => (char.codePointAt(0) ?? 0).toString(16)).join(' ') + ':outline=true:color=false'
}

// Families that would look out of place beside Noto Sans: serif, monospaced, handwritten and display faces.
const ODD = /serif|mono|myeongjo|mincho|batang|coding|headline|emoji|condensed|\b(pen|brush|script|hand|display|narrow|kai|ming|song)\b/i

/** A font file fontconfig named. isPlain: none of its families is an odd one. */
export type Listed = { readonly file: string; readonly isPlain: boolean }

/**
 * The font files of an fc-list answer in FC_FORMAT, best first: a plain sans
 * face before an odd one, regular and upright before any other weight or
 * slant, Noto Sans before any other family, then by path. A file that resvg
 * cannot read (a WOFF) is left out, and so is a line cut short.
 */
export function rankFonts(listing: string): Listed[] {
  const best = new Map<string, number>()
  for (const line of listing.split('\n')) {
    const [file = '', family = '', weight = '', slant = ''] = line.split('\t')
    if (!/^\/.+\.(?:ttf|otf|ttc|otc)$/i.test(file)) continue
    const penalty = (ODD.test(family) ? 8 : 0) + (Number(weight) === 80 && Number(slant) === 0 ? 0 : 4) + (/sans|gothic/i.test(family) ? 0 : 2) + (/^noto sans/i.test(family) ? 0 : 1)
    best.set(file, Math.min(best.get(file) ?? Infinity, penalty))
  }
  return [...best].sort(([a, x], [b, y]) => x - y || (a < b ? -1 : a > b ? 1 : 0)).map(([file, penalty]) => ({ file, isPlain: penalty < 8 }))
}
