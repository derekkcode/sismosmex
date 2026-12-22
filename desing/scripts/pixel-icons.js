/*
 * ▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄
 * █                                                        █
 * █  les gustan mis endpoints?... o porque los ven tanto,  █    ▄██▄██▄
 * █  bastaa me chiveo mil jeje uwu #descubierto #chasepa   █    ▀█████▀
 * █                                                     ▼  █      ▀█▀
 * ▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀
 */
/**
 * Iconos de Discord y WhatsApp en pixel art. Cada letra es un cuadrito de color y el punto es transparente, así que
 * para retocar un icono basta con cambiar su dibujo aquí.
 */
export const PIXEL_ICONS = {
  discord: {
    colors: { l: '#8a94ff', b: '#5865f2', d: '#3f49c4', w: '#ffffff' },
    rows: [
      '....lll......lll....',
      '...lbbbllllllbbbl...',
      '..lbbbbbbbbbbbbbbl..',
      '..bbbbbbbbbbbbbbbb..',
      '.lbbbbbbbbbbbbbbbbl.',
      '.bbbbbbbbbbbbbbbbbb.',
      '.bbbbbwwbbbbwwbbbbb.',
      'lbbbbwwwwbbwwwwbbbbl',
      'bbbbbwwwwbbwwwwbbbbb',
      'bbbbbwwwwbbwwwwbbbbb',
      'bbbbbbwwbbbbwwbbbbbb',
      'bbbbbbbbbbbbbbbbbbbb',
      'bbbbbbbbbbbbbbbbbbbb',
      'dbbbd..dddddd..dbbbd',
      '.dddd..........dddd.',
    ],
  },
  whatsapp: {
    colors: { l: '#6bf09b', g: '#25d366', d: '#149447', w: '#ffffff' },
    rows: [
      '......wwwwwwww......',
      '....wwllllllllww....',
      '...wllggggggggggw...',
      '..wlgggggggggggggw..',
      '.wlgggggggggggggggw.',
      '.wlggwwwggggggggggw.',
      'wlgggwwwgggggggggggw',
      'wlgggwwwgggggggggggw',
      'wlgggwwwgggggggggggw',
      'wggggwwggggggggggggw',
      'wggggwwwgggggggggggw',
      'wgggggwwwgggwwgggggw',
      'wggggggwwwwwwwwggggw',
      'wggggggggwwwwwwgggdw',
      '.wgggggggggwwwwggdw.',
      '.wggggggggggggggddw.',
      '.wggggggggggggdddw..',
      'wggdgggggggddddww...',
      'wggdwwddddddwww.....',
      'wwww..wwwwww........',
    ],
  },
};

/** Un trazo por color con los cuadros seguidos de cada renglón unidos, para que no se vean líneas entre ellos */
function colorPath(rows, letter) {
  const runs = [];
  rows.forEach((row, y) => {
    for (const { 0: run, index: x } of row.matchAll(new RegExp(`${letter}+`, 'g'))) runs.push(`M${x} ${y}h${run.length}v1h-${run.length}z`);
  });
  return runs.join('');
}

/** El icono como SVG. Su tamaño lo da el CSS: `--pixel` es lo que mide cada cuadrito */
export function pixelIconSvg(name) {
  const { colors, rows } = PIXEL_ICONS[name];
  const paths = Object.entries(colors).map(([letter, color]) => `<path fill="${color}" d="${colorPath(rows, letter)}"/>`);
  return `<svg class="pixel-icon" style="--cols: ${rows[0].length}; --rows: ${rows.length};" viewBox="0 0 ${rows[0].length} ${rows.length}" shape-rendering="crispEdges" aria-hidden="true">${paths.join('')}</svg>`;
}
