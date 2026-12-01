// 위원 만화 캐릭터(인라인 SVG, 직접 그린 것). 외부 이미지·글꼴을 쓰지 않는다.
// 표정은 판단에 따라 바뀐다: 강세=웃음, 중립=담담, 약세=찡그림, 기권=눈 감음, 생각 중=위를 봄.
const INK = '#2b2320';
const line = (d, w = 2.4, color = INK) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const shape = (d, fill, w = 2.2) => `<path d="${d}" fill="${fill}" stroke="${INK}" stroke-width="${w}" stroke-linejoin="round"/>`;
const oval = (cx, cy, rx, ry, fill, w = 2.2) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fill}"${w ? ` stroke="${INK}" stroke-width="${w}"` : ''}/>`;

// 얼굴 공통: 눈·입은 표정(mood)에 따라, 눈썹 모양·색은 인물마다 다르다.
function expression(mood, { brow = INK, browWidth = 2.6 } = {}) {
  const pupils = (dy) => `<circle cx="40" cy="${51 + dy}" r="2.6" fill="${INK}"/><circle cx="60" cy="${51 + dy}" r="2.6" fill="${INK}"/>`;
  const eyes = {
    bullish: line('M36.5 52 Q40 47.5 43.5 52') + line('M56.5 52 Q60 47.5 63.5 52'),
    abstain: line('M36.5 51 H43.5') + line('M56.5 51 H63.5'),
    thinking: pupils(-2),
  }[mood] || pupils(0);
  const brows = {
    bullish: ['M34 43 Q40 39 46 42', 'M54 42 Q60 39 66 43'],
    bearish: ['M34 41 L46 45', 'M54 45 L66 41'],
    thinking: ['M34 41 Q40 38 46 40', 'M54 44 H66'],
  }[mood] || ['M34 43 Q40 41.5 46 43', 'M54 43 Q60 41.5 66 43'];
  const mouth = {
    bullish: shape('M41 66 Q50 79 59 66 Z', '#fff', 2),
    bearish: line('M42 72 Q50 64.5 58 72'),
    thinking: oval(53, 69, 3, 2.6, '#7a3b34', 1.6),
    abstain: line('M45 69 H55'),
  }[mood] || line('M43 68.5 Q50 71.5 57 68.5');
  return eyes + brows.map((d) => line(d, browWidth, brow)).join('') + mouth + line('M50 54 Q47 61 51 61.5', 1.8);
}

const roundGlasses = (r, frame = INK, w = 2) => `<g fill="rgba(255,255,255,.18)" stroke="${frame}" stroke-width="${w}"><circle cx="40" cy="51" r="${r}"/><circle cx="60" cy="51" r="${r}"/></g>${line(`M${40 + r} 50 Q50 47 ${60 - r} 50`, w, frame)}`;
const head = (skin, rx = 23, ry = 26) => oval(50 - rx, 55, 4.5, 6.5, skin) + oval(50 + rx, 55, 4.5, 6.5, skin) + oval(50, 53, rx, ry, skin);
const suit = (color) => shape('M14 100 Q16 80 38 76 L50 84 L62 76 Q84 80 86 100 Z', color) + shape('M38 76 L50 92 L62 76 L50 80 Z', '#fff', 1.8);
const tie = (color) => shape('M47 82 L53 82 L56 100 L44 100 Z', color, 1.6);
const bowTie = (color) => shape('M50 84 L40 79 V89 Z', color, 1.6) + shape('M50 84 L60 79 V89 Z', color, 1.6) + oval(50, 84, 2.8, 3, color, 1.6);
const cheeks = oval(33, 62, 4, 2.4, 'rgba(232,110,100,.28)', 0) + oval(67, 62, 4, 2.4, 'rgba(232,110,100,.28)', 0);

// color 는 인물 구분색(카드 테두리·배경). 판단 색(빨강=강세, 파랑=약세)과 겹치지 않게 고른다.
const CHARACTERS = {
  buffett: { // 흰 옆머리, 풍성한 흰 눈썹, 안경, 빨간 넥타이
    color: '#e8a13a',
    draw: (mood) => suit('#33425e') + tie('#c0392b') + head('#f6c9a8')
      + shape('M28 52 Q20 50 23 38 Q27 26 38 28 Q31 34 30 42 Z', '#eef0f2') + shape('M72 52 Q80 50 77 38 Q73 26 62 28 Q69 34 70 42 Z', '#eef0f2')
      + line('M39 29 Q50 21 61 29', 3, '#d9dde2') + line('M43 31 Q50 26 57 31', 2.4, '#d9dde2')
      + cheeks + expression(mood, { brow: '#c9ced6', browWidth: 4 }) + roundGlasses(9, '#6b5a48'),
  },
  graham: { // 1930년대 교수풍: 넘긴 짙은 머리, 동그란 금테 안경, 나비넥타이
    color: '#9c7a55',
    draw: (mood) => suit('#6d5743') + bowTie('#3d4f3a') + head('#f2c4a0', 22, 26)
      + shape('M27 50 Q22 24 50 23 Q78 22 73 50 Q71 38 66 34 Q54 40 40 31 Q31 36 27 50 Z', '#4a342a')
      + line('M42 29 Q54 35 66 29', 1.6, '#8a6a58')
      + expression(mood, { brow: '#4a342a' }) + roundGlasses(7.5, '#b8860b', 1.8),
  },
  munger: { // 벗겨진 정수리, 아주 두꺼운 안경
    color: '#4f9d69',
    draw: (mood) => suit('#4b4f58') + tie('#2f6b4f') + head('#f1bf9d', 24, 26)
      + shape('M27 55 Q21 52 24 42 Q27 37 31 39 Q28 46 29 54 Z', '#dfe2e6') + shape('M73 55 Q79 52 76 42 Q73 37 69 39 Q72 46 71 54 Z', '#dfe2e6')
      + line('M40 34 Q50 31.5 60 34', 1.4, '#c98f6f') + oval(42, 33, 5, 2.6, 'rgba(255,255,255,.45)', 0)
      + expression(mood, { brow: '#b9bec6', browWidth: 3 })
      + oval(40, 51, 9.5, 9.5, 'rgba(180,220,255,.22)', 3.8) + oval(60, 51, 9.5, 9.5, 'rgba(180,220,255,.22)', 3.8) + line('M49.5 50 H50.5', 3.2)
      + line('M26.5 49 L30.5 50', 3) + line('M73.5 49 L69.5 50', 3),
  },
  lynch: { // 숱 많은 은백색 머리
    color: '#8e6cc8',
    draw: (mood) => suit('#2f3b52') + tie('#7d5ba6') + head('#f5c6a5')
      + shape('M25 56 Q14 40 24 30 Q22 17 39 20 Q47 9 61 18 Q79 15 77 31 Q87 41 75 56 Q76 40 68 34 Q60 41 48 34 Q37 43 31 38 Q26 45 25 56 Z', '#f4f4f6')
      + line('M34 28 Q42 20 52 25', 1.6, '#c6c9d0') + line('M56 24 Q66 21 71 30', 1.6, '#c6c9d0')
      + cheeks + expression(mood, { brow: '#a9aeb8', browWidth: 3 }),
  },
  druckenmiller: { // 짧게 친 회갈색 머리, 노타이
    color: '#2a9d9d',
    draw: (mood) => suit('#22262e') + line('M42 79 L50 90 L58 79', 1.6) + head('#edbb98', 22.5, 26.5)
      + shape('M28 47 Q25 25 50 25 Q75 25 72 47 Q69 36 63 33 Q50 36 37 33 Q31 36 28 47 Z', '#8d867d')
      + line('M39 30 L43 27 M48 31 L52 27.5 M58 30.5 L62 28', 1.5, '#d8d3ca')
      + line('M33 58 Q35 66 40 70', 1.2, 'rgba(120,80,60,.45)') + line('M67 58 Q65 66 60 70', 1.2, 'rgba(120,80,60,.45)')
      + expression(mood, { brow: '#6f675d', browWidth: 3 }),
  },
  sacerdote: { // 옆가르마를 탄 짙은 갈색 머리, 노타이
    color: '#7f8f2f',
    draw: (mood) => suit('#2b3445') + line('M42 79 L50 90 L58 79', 1.6) + head('#f3c3a0', 22.5, 26)
      + shape('M27 49 Q22 22 50 22 Q79 21 73 49 Q70 36 65 32 Q52 38 39 29 Q36 38 29 40 Z', '#5b3d28')
      + line('M39 29 Q38 25 41 23', 1.6, '#8a6446') + line('M47 27 Q58 31 66 27', 1.4, '#8a6446')
      + cheeks + expression(mood, { brow: '#4d3422', browWidth: 2.8 }),
  },
  chair: { // 의장 와룡선생. 그림은 CHAIR_IMAGE 를 쓰고, 여기서는 구분색만 쓴다(draw 는 쓰이지 않음)
    color: '#2f8f8b',
    draw: () => suit('#3a4660') + tie('#c79a3b')
      + shape('M24 38 L26 16 L42 27 Q50 24 58 27 L74 16 L76 38 Q82 76 50 78 Q18 76 24 38 Z', '#a9794f')
      + oval(39, 48, 13, 13, '#fdf3e1') + oval(61, 48, 13, 13, '#fdf3e1')
      + oval(40, 49, 4.5, 4.5, INK, 0) + oval(60, 49, 4.5, 4.5, INK, 0) + oval(41.5, 47.5, 1.5, 1.5, '#fff', 0) + oval(61.5, 47.5, 1.5, 1.5, '#fff', 0)
      + shape('M45 58 L55 58 L50 68 Z', '#f0a830', 1.8)
      + line('M38 71 l3 3 3-3 M47 72 l3 3 3-3 M56 71 l3 3 3-3', 1.6, '#6e4a2e'),
  },
};

const characterColor = (id) => (CHARACTERS[id] || CHARACTERS.chair).color;

// mood: bullish | neutral | bearish | abstain | thinking
// 의장 와룡선생은 사용자가 준 그림(wollong.jpg)을 쓴다. 표정은 바뀌지 않는다.
const CHAIR_IMAGE = `${UI_BASE}wollong.jpg`;

function avatar(id, { mood = 'neutral', label = '' } = {}) {
  const c = CHARACTERS[id] || CHARACTERS.chair;
  const a11y = label ? `role="img" aria-label="${esc(label)} 캐릭터"` : 'aria-hidden="true"';
  const art = id === 'chair'
    ? `<image href="${CHAIR_IMAGE}" x="0" y="0" width="100" height="100" preserveAspectRatio="xMidYMid slice" style="clip-path:circle(48px at 50px 50px) view-box"/>`
    : `<g style="clip-path:circle(48px at 50px 50px) view-box">${c.draw(mood)}</g>`;
  return `<svg class="avatar" viewBox="0 0 100 100" ${a11y} style="--who:${c.color}"><circle class="avatar-bg" cx="50" cy="50" r="48"/>${art}<circle class="avatar-ring" cx="50" cy="50" r="48"/></svg>`;
}
