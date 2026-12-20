/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Lugares en japonés para el monitor en ese idioma: "10 km al Norte de Acapulco, Guerrero" → "ゲレロ州アカプルコの北10km".
 * Los estados, países y nombres conocidos vienen de una tabla; las demás ciudades se escriben en katakana según
 * cómo se pronuncian en español (Pinotepa Nacional → ピノテパ・ナシオナル)
 */

// Estados de México (con 州, como se escriben en Japón)
const MX_STATES = {
  'aguascalientes': 'アグアスカリエンテス州', 'baja california': 'バハ・カリフォルニア州',
  'baja california sur': 'バハ・カリフォルニア・スル州', 'campeche': 'カンペチェ州', 'chiapas': 'チアパス州',
  'chihuahua': 'チワワ州', 'ciudad de mexico': 'メキシコシティ', 'coahuila': 'コアウイラ州', 'colima': 'コリマ州',
  'durango': 'ドゥランゴ州', 'estado de mexico': 'メキシコ州', 'mexico': 'メキシコ州', 'guanajuato': 'グアナフアト州',
  'guerrero': 'ゲレロ州', 'hidalgo': 'イダルゴ州', 'jalisco': 'ハリスコ州', 'michoacan': 'ミチョアカン州',
  'morelos': 'モレロス州', 'nayarit': 'ナヤリット州', 'nuevo leon': 'ヌエボ・レオン州', 'oaxaca': 'オアハカ州',
  'puebla': 'プエブラ州', 'queretaro': 'ケレタロ州', 'quintana roo': 'キンタナ・ロー州', 'san luis potosi': 'サン・ルイス・ポトシ州',
  'sinaloa': 'シナロア州', 'sonora': 'ソノラ州', 'tabasco': 'タバスコ州', 'tamaulipas': 'タマウリパス州',
  'tlaxcala': 'トラスカラ州', 'veracruz': 'ベラクルス州', 'yucatan': 'ユカタン州', 'zacatecas': 'サカテカス州',
};

// Abreviaturas de estado que usa el SSN ("113 km al SUR de SALINA CRUZ, OAX")
const STATE_ABBR = {
  ags: 'aguascalientes', bc: 'baja california', bcs: 'baja california sur', camp: 'campeche', chis: 'chiapas',
  chih: 'chihuahua', cdmx: 'ciudad de mexico', coah: 'coahuila', col: 'colima', dgo: 'durango', edomex: 'estado de mexico',
  mex: 'estado de mexico', gto: 'guanajuato', gro: 'guerrero', hgo: 'hidalgo', jal: 'jalisco', mich: 'michoacan',
  mor: 'morelos', nay: 'nayarit', nl: 'nuevo leon', oax: 'oaxaca', pue: 'puebla', qro: 'queretaro', qroo: 'quintana roo',
  slp: 'san luis potosi', sin: 'sinaloa', son: 'sonora', tab: 'tabasco', tamps: 'tamaulipas', tlax: 'tlaxcala',
  ver: 'veracruz', yuc: 'yucatan', zac: 'zacatecas',
};

// Países, regiones y lugares con nombre propio en japonés
const KNOWN = {
  'ee. uu.': 'アメリカ', 'eeuu': 'アメリカ', 'estados unidos': 'アメリカ', 'california': 'カリフォルニア州', 'arizona': 'アリゾナ州',
  'texas': 'テキサス州', 'alaska': 'アラスカ', 'hawai': 'ハワイ', 'canada': 'カナダ', 'guatemala': 'グアテマラ',
  'belice': 'ベリーズ', 'el salvador': 'エルサルバドル', 'honduras': 'ホンジュラス', 'nicaragua': 'ニカラグア',
  'costa rica': 'コスタリカ', 'panama': 'パナマ', 'cuba': 'キューバ', 'islas caiman': 'ケイマン諸島', 'jamaica': 'ジャマイカ',
  'haiti': 'ハイチ', 'republica dominicana': 'ドミニカ共和国', 'puerto rico': 'プエルトリコ', 'colombia': 'コロンビア',
  'ecuador': 'エクアドル', 'galapagos': 'ガラパゴス諸島', 'galapagos, ecuador': 'エクアドル・ガラパゴス諸島', 'francia': 'フランス', 'isla clipperton': 'クリッパートン島',
  'peru': 'ペルー', 'chile': 'チリ', 'argentina': 'アルゼンチン', 'bolivia': 'ボリビア', 'venezuela': 'ベネズエラ',
  'brasil': 'ブラジル', 'japon': '日本', 'honshu': '本州', 'hokkaido': '北海道', 'kyushu': '九州', 'shikoku': '四国',
  'okinawa': '沖縄', 'islas kuriles': '千島列島', 'kamchatka': 'カムチャツカ半島', 'rusia': 'ロシア', 'china': '中国',
  'taiwan': '台湾', 'filipinas': 'フィリピン', 'mindanao': 'ミンダナオ島', 'luzon': 'ルソン島', 'indonesia': 'インドネシア',
  'sumatra': 'スマトラ島', 'java': 'ジャワ島', 'papua nueva guinea': 'パプアニューギニア', 'nueva bretana': 'ニューブリテン島',
  'nueva irlanda': 'ニューアイルランド島', 'islas salomon': 'ソロモン諸島', 'vanuatu': 'バヌアツ',
  'nueva caledonia': 'ニューカレドニア', 'islas de la lealtad': 'ロイヤルティ諸島', 'fiyi': 'フィジー', 'islas fiyi': 'フィジー諸島',
  'tonga': 'トンガ', 'samoa': 'サモア', 'islas kermadec': 'ケルマデック諸島', 'nueva zelanda': 'ニュージーランド',
  'islas aleutianas': 'アリューシャン列島', 'islas marianas': 'マリアナ諸島', 'islas sandwich del sur': 'サウスサンドウィッチ諸島',
  'islas andaman': 'アンダマン諸島', 'islas nicobar': 'ニコバル諸島', 'islas ryukyu': '琉球諸島', 'islas izu': '伊豆諸島',
  'islas bonin': '小笠原諸島', 'turquia': 'トルコ', 'iran': 'イラン', 'afganistan': 'アフガニスタン', 'pakistan': 'パキスタン',
  'tayikistan': 'タジキスタン', 'india': 'インド', 'nepal': 'ネパール', 'myanmar': 'ミャンマー', 'grecia': 'ギリシャ',
  'italia': 'イタリア', 'marruecos': 'モロッコ', 'argelia': 'アルジェリア', 'dorsal mesoatlantica': '大西洋中央海嶺',
  'dorsal del pacifico oriental': '東太平洋海嶺', 'dorsal pacifico-antartica': '太平洋南極海嶺', 'america': 'アメリカ大陸',
  'oceano pacifico': '太平洋', 'oceano atlantico': '大西洋', 'golfo de mexico': 'メキシコ湾', 'golfo de california': 'カリフォルニア湾',
  'golfo de tehuantepec': 'テワンテペク湾', 'mar caribe': 'カリブ海', 'frontera mexicana': 'メキシコ国境',
};

// Rumbos ("al Sureste de") y lados de la costa
const DIRECTIONS = {
  norte: '北', sur: '南', este: '東', oeste: '西', noreste: '北東', noroeste: '北西', sureste: '南東', suroeste: '南西',
  'nor-noreste': '北北東', 'este-noreste': '東北東', 'este-sureste': '東南東', 'sur-sureste': '南南東',
  'sur-suroeste': '南南西', 'oeste-suroeste': '西南西', 'oeste-noroeste': '西北西', 'nor-noroeste': '北北西',
};
const PARTS = { centro: '中部', sur: '南部', norte: '北部', este: '東部', oeste: '西部' };

/** Minúsculas, sin acentos (la ñ se queda) ni espacios de sobra: la llave de las tablas */
function key(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/ñ/g, '\u0001')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u0001/g, 'ñ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Sílabas en katakana: consonante (o grupo) + vocal
const KANA = {
  '': ['ア', 'エ', 'イ', 'オ', 'ウ'], k: ['カ', 'ケ', 'キ', 'コ', 'ク'], g: ['ガ', 'ゲ', 'ギ', 'ゴ', 'グ'],
  s: ['サ', 'セ', 'シ', 'ソ', 'ス'], t: ['タ', 'テ', 'ティ', 'ト', 'トゥ'], d: ['ダ', 'デ', 'ディ', 'ド', 'ドゥ'],
  n: ['ナ', 'ネ', 'ニ', 'ノ', 'ヌ'], j: ['ハ', 'ヘ', 'ヒ', 'ホ', 'フ'], f: ['ファ', 'フェ', 'フィ', 'フォ', 'フ'],
  b: ['バ', 'ベ', 'ビ', 'ボ', 'ブ'], p: ['パ', 'ペ', 'ピ', 'ポ', 'プ'], m: ['マ', 'メ', 'ミ', 'モ', 'ム'],
  y: ['ヤ', 'イェ', 'イ', 'ヨ', 'ユ'], r: ['ラ', 'レ', 'リ', 'ロ', 'ル'], w: ['ワ', 'ウェ', 'ウィ', 'ウォ', 'ウ'],
  ch: ['チャ', 'チェ', 'チ', 'チョ', 'チュ'], ñ: ['ニャ', 'ニェ', 'ニ', 'ニョ', 'ニュ'], ll: ['ジャ', 'ジェ', 'ジ', 'ジョ', 'ジュ'],
  sh: ['シャ', 'シェ', 'シ', 'ショ', 'シュ'], ts: ['ツァ', 'ツェ', 'ツィ', 'ツォ', 'ツ'], gw: ['グア', 'グエ', 'グイ', 'グオ', 'グ'],
};
// Consonante sin vocal después
const CODA = {
  k: 'ク', g: 'グ', s: 'ス', t: 'ト', d: 'ド', j: 'フ', f: 'フ', b: 'ブ', p: 'プ', y: 'イ', r: 'ル', w: 'ウ',
  ch: 'チ', ñ: 'ニ', ll: 'ル', sh: 'シュ', ts: 'ツ', gw: 'グ',
};
const VOWEL_INDEX = { a: 0, e: 1, i: 2, o: 3, u: 4 };
const isVowel = (c) => c in VOWEL_INDEX;

/** Una palabra en español, en katakana según su pronunciación (México): Chilpancingo → チルパンシンゴ */
export function spanishToKatakana(word) {
  const w = key(word).replace(/[^a-zñü]/g, '');
  if (!w) return '';
  // Sonidos de la palabra: [consonante, vocal] con '' cuando falta una de las dos
  const units = [];
  let i = 0;
  const next = (n = 1) => w[i + n] || '';
  while (i < w.length) {
    const c = w[i];
    if (isVowel(c)) { units.push(['', c]); i++; continue; }
    let cons = null;
    let len = 1;
    if (c === 'c' && next() === 'h') { cons = 'ch'; len = 2; }
    else if (c === 'l' && next() === 'l') { cons = 'll'; len = 2; }
    else if (c === 'r' && next() === 'r') { cons = 'r'; len = 2; }
    else if (c === 't' && (next() === 'z' || next() === 's') && isVowel(next(2))) { cons = 'ts'; len = 2; }
    else if (c === 'q' && next() === 'u') { cons = 'k'; len = 2; } // que, qui
    else if (c === 'g' && next() === 'ü') { cons = 'gw'; len = 2; }
    else if (c === 'g' && next() === 'u' && (next(2) === 'e' || next(2) === 'i')) { cons = 'g'; len = 2; } // gue, gui
    else if (c === 'g') cons = next() === 'e' || next() === 'i' ? 'j' : 'g';
    else if (c === 'c') {
      if (next() === 'c') { units.push(['k', '']); cons = 's'; len = 2; } // acción
      else cons = next() === 'e' || next() === 'i' ? 's' : 'k';
    }
    else if (c === 'h') {
      // La h no suena; "hua", "hue" suenan como wa, we
      if (next() === 'u' && isVowel(next(2))) { cons = 'w'; len = 2; }
      else { i++; continue; }
    }
    else if (c === 'x') {
      // México y Oaxaca (j), Taxco y Tuxtla (s), Xochimilco (s)
      if (i === 0) cons = 's';
      else if (isVowel(next()) && isVowel(w[i - 1])) cons = 'j';
      else if (!next()) { units.push(['k', '']); cons = 's'; }
      else cons = 's';
    }
    else if (c === 'y') {
      if (!isVowel(next())) { units.push(['', 'i']); i++; continue; } // Monterrey, Reynosa
      cons = 'y';
    }
    else if (c === 'z') cons = 's';
    else if (c === 'v') cons = 'b';
    else if (c === 'l') cons = 'r';
    else if (c === 'ü') { units.push(['', 'u']); i++; continue; }
    else if (c === 'k' || c === 'w' || c === 'j' || c === 'ñ' || c === 'b' || c === 'd' || c === 'f' || c === 'm' || c === 'n' || c === 'p' || c === 'r' || c === 's' || c === 't') cons = c;
    else { i++; continue; }
    i += len;
    const v = w[i];
    if (v && isVowel(v)) { units.push([cons, v]); i++; }
    else units.push([cons, '']);
  }
  return units.map(([c, v]) => {
    if (v) return (KANA[c] || KANA[''])[VOWEL_INDEX[v]];
    if (c === 'n' || c === 'm') return 'ン';
    return CODA[c] || '';
  }).join('');
}

// Palabras con su forma usual en japonés y abreviaturas del SSN ("CD HIDALGO" es Ciudad Hidalgo)
const WORDS = {
  ciudad: 'シウダー', cd: 'シウダー', pto: 'プエルト', sta: 'サンタ', sto: 'サント', gral: 'ヘネラル', san: 'サン',
};

/** Varias palabras: cada una en katakana, unidas con ・ (Salina Cruz → サリナ・クルス) */
function transliterate(name) {
  return String(name || '')
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((word) => {
      const known = WORDS[key(word).replace(/\.$/, '')];
      if (known) return known;
      if (!/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(word)) return word;
      return /^[A-Z0-9]{2,5}$/.test(word) ? word : spanishToKatakana(word);
    })
    .filter(Boolean)
    .join('・');
}

/** Un nombre suelto (ciudad, estado o país) en japonés */
function nameJa(name) {
  const k = key(name);
  if (!k) return '';
  if (MX_STATES[k]) return MX_STATES[k];
  if (STATE_ABBR[k.replace(/\.$/, '')]) return MX_STATES[STATE_ABBR[k.replace(/\.$/, '')]];
  if (KNOWN[k]) return KNOWN[k];
  return transliterate(name);
}

/**
 * Una localidad con su estado o país, en el orden japonés: "Acapulco, Guerrero" → "ゲレロ州アカプルコ",
 * "Kokopo, Papúa Nueva Guinea" → "パプアニューギニア、ココポ"
 */
function placeJa(text) {
  const parts = String(text || '').split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  const whole = key(parts.join(', '));
  if (MX_STATES[whole] || KNOWN[whole]) return MX_STATES[whole] || KNOWN[whole];
  // La región es la parte final más larga que se conoce ("California, EE. UU.", "Galápagos, Ecuador")
  for (let cut = 1; cut < parts.length; cut++) {
    const regionText = parts.slice(cut).join(', ');
    const regionKey = key(regionText);
    const abbr = STATE_ABBR[regionKey.replace(/\.$/, '')];
    let region = MX_STATES[regionKey] || (abbr && MX_STATES[abbr]) || KNOWN[regionKey];
    if (!region && regionKey.endsWith('ee. uu.')) region = `アメリカ・${nameJa(parts[cut])}`;
    if (!region) continue;
    const city = parts.slice(0, cut).map(nameJa).join('・');
    return /[州県]$/.test(region) ? `${region}${city}` : `${region}、${city}`;
  }
  return parts.map(nameJa).join('、');
}

/** Un lugar del monitor en japonés; las frases en español ("Cerca de", "km al Sur de") toman el orden japonés */
export function toJapanesePlace(text) {
  let place = String(text || '').trim();
  if (!place) return '';
  // Lo que ya viene en japonés (o sin letras latinas) se queda igual
  if (!/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/.test(place)) return place;
  // El SSN escribe el rumbo y el lugar en mayúsculas ("113 km al SUR de SALINA CRUZ, OAX"): se pasan a minúsculas
  // para leerlos, sin tocar su abreviatura de estado
  const ssnCaps = /\bal\s+[A-ZÁÉÍÓÚÑ-]{3,}\s+de\b/.test(place) || /^CERCA DE\b/.test(place);
  if (ssnCaps || (/\s/.test(place) && place === place.toUpperCase() && /[A-ZÁÉÍÓÚÑ]{3}/.test(place))) {
    place = place.replace(/([^,]+)(,\s*[A-Z.]{2,6})?$/, (_, body, abbr = '') => body.toLowerCase() + abbr);
  }
  // Lo que va entre paréntesis al final: "(Océano Pacífico)" → "（太平洋）"
  let suffix = '';
  place = place.replace(/\s*\(([^)]*)\)\s*$/, (_, inner) => {
    const innerKey = key(inner).replace(/^oceano /, 'oceano ');
    suffix = `（${KNOWN[innerKey] || toJapanesePlace(inner)}）`;
    return '';
  });

  let m;
  let out;
  if ((m = /^(\d+(?:[.,]\d+)?)\s*km\s+al\s+([a-zá-úñ-]+)\s+de\s+(.+)$/i.exec(place)) && DIRECTIONS[key(m[2])]) {
    out = `${placeJa(m[3])}の${DIRECTIONS[key(m[2])]}${m[1]}km`;
  } else if ((m = /^frente a la costa(?:\s+([a-z]+))?\s+de\s+(.+)$/i.exec(place))) {
    out = `${toJapanesePlace(m[2])}${m[1] && DIRECTIONS[key(m[1])] ? `${DIRECTIONS[key(m[1])]}方` : ''}沖`;
  } else if ((m = /^cerca de la costa(?:\s+([a-z]+))?\s+de\s+(.+)$/i.exec(place))) {
    out = `${toJapanesePlace(m[2])}${m[1] && DIRECTIONS[key(m[1])] ? DIRECTIONS[key(m[1])] : ''}沿岸`;
  } else if ((m = /^cerca de\s+(.+)$/i.exec(place))) {
    out = `${placeJa(m[1])}付近`;
  } else if ((m = /^al\s+([a-z-]+)\s+de\s+(.+)$/i.exec(place)) && DIRECTIONS[key(m[1])]) {
    out = `${toJapanesePlace(m[2])}の${DIRECTIONS[key(m[1])]}`;
  } else if ((m = /^regi[oó]n de\s+(.+)$/i.exec(place))) {
    out = toJapanesePlace(m[1]);
  } else if ((m = /^(centro|sur|norte|este|oeste) de\s+(.+)$/i.exec(place)) && PARTS[key(m[1])]) {
    out = `${placeJa(m[2])}${PARTS[key(m[1])]}`;
  } else if (/^fuera de/i.test(place)) {
    out = '国外';
  } else {
    out = placeJa(place);
  }
  return `${out}${suffix}`;
}
