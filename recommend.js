// 추천 순서: 후보 만들기(메뉴 + 브랜드 메뉴 + 레시피) → 거르기(해먹기/배달, 오늘 이미 나온 것)
//           → 뜨거운 정도 × 끼니 가중치로 날짜별 제비뽑기 → 같은 브랜드·사람은 한 번에 하나만
//           → 3개를 고를 때 서로 비슷한 것은 밀어낸다

// 끼니 가중치: [가볍게, 보통, 거하게] 메뉴에 곱하는 값. 0이면 아예 제외.
const FIT = {
  lunch:  { normal: [1.2, 1.0, 0],   hearty: [0, 0.3, 2.5] },
  dinner: { normal: [0.8, 1.0, 1.1], hearty: [0, 0.3, 2.5] },
};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const isRecipe = m => m.kind === 'recipe' || m.kind === 'variant';

// 비슷한 정도를 재는 특징: 주재료, 형태(면·밥·떡·빵), 매운맛, 종류(한식·중식…), 후보 유형.
// 화면에는 보이지 않는다. 추천 3개가 "제육볶음 / 고추장불고기 / 매운 돼지덮밥"처럼 겹치지 않게 하는 데만 쓴다.
const PROTEINS = ['소고기', '돼지고기', '닭고기', '해산물', '두부·콩', '계란'];
const FORMS = ['면', '밥', '떡', '빵·밀가루'];
function features(kind, like) {
  const f = ['유형:' + (kind === 'variant' ? 'recipe' : kind)];
  if (!like) return f;
  const p = PROTEINS.find(x => like.ingredients.includes(x)), s = FORMS.find(x => like.ingredients.includes(x));
  if (p) f.push('주재료:' + p);
  if (s) f.push('형태:' + s);
  if (like.ingredients.includes('매운맛')) f.push('매운맛');
  f.push('종류:' + like.cuisine);
  return f;
}

// 후보마다 heat(뜨거운 정도)를 매긴다. trends 는 collect.js 가 만든 검색량 자료.
//  - 메뉴: 사람이 매긴 유행 점수 × 최근 언급
//  - 브랜드 메뉴·레시피: 50 × 검색량(0.5~2.5배) × 최근 언급 × 블로그 언급, 신메뉴는 1.3배. 다 곱한 값은 125를 넘지 못한다
//    검색 관심도는 vol 10(검토를 통과한 후보들의 중간쯤, 네이버 기준)을 1배로 보고 루트를 씌운다. vol 2.5면 0.5배, 63이면 2.5배.
//  - 최근 언급 = 지난주 대비 상승(0.7~2배) × 어제의 반짝(0.8~1.5배). 모든 항에 상한·하한이 있어서 한 지표가 순위를 휘두르지 못한다.
//  메뉴에 검색량을 곱하지 않는 이유: "김치찌개" 같은 일반 이름은 검색량이 늘 커서, 곱하면 유행과 상관없이 항상 위에 온다.
//  - 블로그 언급(blog7: 최근 7일 네이버 블로그 글 수 어림값): 같은 무리의 중간값을 1배로 보고 루트를 씌운다. 값이 없으면 1배.
//    브랜드 메뉴·레시피·세부 종류는 0.7~1.5배. 메뉴는 위와 같은 이유로 0.9~1.1배만 준다
//    (일반 이름은 글이 너무 많아 값이 "적어도 이만큼"으로 뭉치고, 블로그에 거의 안 나오는 메뉴만 조금 내려간다).
// curation: 검토 결과(data/curation.js). 브랜드 메뉴·레시피·세부 종류는 ok 에 있는 것만 쓰고, rename 에 있으면 그 이름으로 보여 준다.
// brands: data/seeds.js 의 BRANDS. 브랜드 메뉴가 어떤 음식인지(like)를 알려 준다.
// today: 오늘 날짜(YYYY-MM-DD). 값마다 언제 잰 것인지(at)가 있어서, 오래된 값은 덜 믿는다.
function buildPool(menus, trends, curation, brands = [], today = new Date().toLocaleDateString('sv')) {
  const pass = new Set(curation.ok);
  const menu = name => menus.find(m => m.name === name);
  // age: 잰 지 며칠 됐는지. 수집이 막혀서 지난 값을 그대로 쓴 항목은 age 가 커진다.
  const age = x => Math.max(0, Math.round((Date.parse(today) - Date.parse(x.at ?? trends.updated ?? today)) / 864e5));
  trends = { ...trends, items: trends.items
    .filter(x => (x.kind === 'dish' && x.name === x.base) || pass.has(x.name))
    // id 는 바뀌지 않는 이름(검색어 그대로), name 은 화면에 보여 줄 이름
    .map(x => ({ ...x, id: x.name, name: curation.rename[x.name] ?? x.name, note: curation.notes?.[x.name] ?? '', age: age(x) }))
    // 한 달 넘게 다시 재지 못한 브랜드 메뉴·레시피는 후보에서 뺀다 (단종됐거나 더는 찾지 않는 것일 수 있다)
    .filter(x => x.age <= 30 || (x.kind === 'dish' && x.id === x.base)) };
  const by = new Map(trends.items.map(x => [x.name, x]));
  // 검색량이 너무 작으면(vol 2 미만) 0→1도 "2배"로 보이는 잡음이라 최근 언급을 반영하지 않는다.
  // 오래된 값은 점점 덜 반영한다: 잰 지 하루면 3분의 2, 이틀이면 3분의 1, 사흘이 넘으면 반영하지 않는다.
  const live = x => x && x.vol >= 2 ? (clamp(x.rise, 0.7, 2) * clamp(x.day, 0.8, 1.5)) ** clamp(1 - x.age / 3, 0, 1) : 1;
  // 검색 관심도 자체도 오래되면 덜 믿는다: 잰 지 사흘까지는 그대로, 그 뒤로 점점 줄여서 두 주가 지나면 기본값(1배)으로 본다.
  // 이렇게 하지 않으면 3주 전에 잠깐 떴던 메뉴가 그때 점수 그대로 계속 위에 남는다.
  const fresh = x => clamp(1 - (x.age - 3) / 11, 0, 1);
  // 블로그 언급 배수. 메뉴끼리, 구체적인 후보끼리 따로 중간값을 잡는다. 검색 관심도처럼 오래된 값은 1배로 돌아간다.
  const isBase = x => x.kind === 'dish' && x.id === x.base;
  const mid = xs => { const s = xs.filter(x => x.blog7 != null).map(x => x.blog7).sort((a, b) => a - b); return Math.max(s[s.length >> 1] ?? 1, 1); };
  const midBase = mid(trends.items.filter(isBase)), midSpec = mid(trends.items.filter(x => !isBase(x)));
  const blog = x => {
    if (x?.blog7 == null) return 1;
    const [m, lo, hi] = isBase(x) ? [midBase, 0.9, 1.1] : [midSpec, 0.7, 1.5];
    return 1 + (clamp(Math.sqrt(x.blog7 / m), lo, hi) - 1) * fresh(x);
  };
  // 다 곱한 값에도 상한(125 = 기본 50의 2.5배)을 둔다. 검색량·상승·블로그는 같이 움직여서, 상한이 없으면 한 후보가 8배까지 올라가
  // 첫 화면의 5분의 1을 혼자 차지했다(성시경 라면). 125는 가장 뜨거운 메뉴(짬뽕 등)와 비슷한 높이다.
  const specific = x => Math.min(125, 50 * (1 + (clamp(Math.sqrt(x.vol / 10), 0.5, 2.5) - 1) * fresh(x)) * live(x) * blog(x) * (x.isNew && x.age < 3 ? 1.3 : 1));
  // label: 카드 제목으로 보여 줄 이름. 가게 메뉴와 유명인 레시피는 가게·사람 이름을 뗀 음식 이름만 쓴다("bhc 뿌링클" → "뿌링클", "류수영 제육볶음" → "제육볶음").
  // 가게·사람 이름을 제목에 크게 쓰면 그쪽이 추천하거나 제휴한 것처럼 읽힐 수 있어서다(법률조사-2026-11-26.md). name 은 기록·검색에 쓰는 이름으로 그대로 둔다.
  const label = x => x.name.toLowerCase().startsWith(x.base.toLowerCase() + ' ') ? x.name.slice(x.base.length + 1) : x.name;
  return [
    ...menus.map(m => ({
      ...m, id: m.name, base: m.name, kind: 'dish', vol: by.get(m.name)?.vol ?? 0, rise: by.get(m.name)?.rise ?? 1, age: by.get(m.name)?.age ?? 0,
      heat: m.trend * live(by.get(m.name)) * blog(by.get(m.name)),
      feat: features('dish', m),
      // 수육 → 라면스프 수육처럼 요즘 많이 찾는 세부 종류 두 개
      variants: trends.items.filter(x => x.kind === 'dish' && x.base === m.name && x.name !== m.name).sort((a, b) => b.vol - a.vol).slice(0, 2),
    })),
    ...trends.items.filter(x => x.kind === 'brand').map(x => ({ ...x, label: label(x), home: false, delivery: true, heat: specific(x),
      feat: features('brand', menu(brands.find(b => b.name === x.base)?.like)) })),
    // 유명인 레시피는 이름에 들어 있는 메뉴(제육볶음 등)의 특징을 따른다
    ...trends.items.filter(x => x.kind === 'recipe').map(x => ({ ...x, label: label(x), home: true, delivery: false, heat: specific(x),
      feat: features('recipe', menus.find(m => x.name.includes(m.name))) })),
    // 해 먹을 수 있는 메뉴의 세부 종류(삼겹살 수육, 라면스프 수육)는 레시피 후보로도 쓴다
    ...trends.items.filter(x => x.kind === 'dish' && x.name !== x.base && menu(x.base)?.home)
      .map(x => ({ ...x, kind: 'variant', home: true, delivery: false, heat: specific(x), feat: features('variant', menu(x.base)) })),
  ];
}

// 같은 글자면 항상 같은 0~1 값 → 같은 날 같은 조건이면 추천 순서가 안 바뀐다
function hash01(s) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822519); h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// o: { meal:'lunch'|'dinner', mode:'home'|'delivery', hearty, exclude:[이미 나온 이름], damp:{이름: 0~1} }
//   damp: 며칠 안에 먹은 메뉴처럼 덜 나오게 할 것. 0.25면 뽑힐 확률이 4분의 1이 된다.
function recommend(pool, o, seed) {
  const fit = FIT[o.meal][o.hearty ? 'hearty' : 'normal'];
  const used = new Set();
  return pool
    .filter(m => m[o.mode] && !o.exclude.includes(m.name))
    // 가중 제비뽑기: race 가 작을수록 앞에 온다. 앞에 올 확률은 heat² × 끼니 가중치에 비례한다.
    // 제곱인 이유: 후보가 수백 개라서, 제곱하지 않으면 뜨거운 메뉴가 묻힌다.
    .map(m => ({ ...m, race: -Math.log(hash01(seed + m.name)) / (m.heat ** 2 * fit[m.weight - 1] * (o.damp?.[m.name] ?? 1)) }))
    .filter(m => Number.isFinite(m.race)) // 끼니 가중치가 0인 것은 여기서 빠진다
    .sort((a, b) => a.race - b.race)
    // bhc 메뉴만 셋이 뜨지 않게(base). 그리고 같은 음식이 두 번 뜨지 않게: 성시경 라면과 윤남노 라면은 카드에 둘 다 "라면"으로 보인다.
    .filter(m => { const keys = [m.base, m.kind === 'recipe' ? m.label : m.name]; return !keys.some(k => used.has(k)) && keys.every(k => used.add(k)); });
}

// 한 번에 띄울 3개를 하나씩 고른다.
//  - 해먹기에서는 레시피(유명인 레시피·세부 종류)가 주가 되도록 앞의 둘을 레시피에서 고른다.
//  - 이미 고른 것과 겹치는 특징 하나마다 뽑힐 확률을 3분의 1로 줄인다. 금지가 아니라 감점이라, 후보가 적을 때는 비슷한 것도 나온다.
//  - avoid: 방금까지 계속 넘긴 메뉴들의 공통 특징. 여기에 걸리는 것도 같은 식으로 감점한다.
//  - pin: 사용자가 트렌드 탭에서 직접 고른 메뉴. 끼니 가중치와 상관없이 맨 앞에 넣고(직접 고른 것이 우선),
//    나머지 둘은 같은 계열(삼겹살을 골랐으면 삼겹살 수육)을 빼고 고른다.
function pickThree(sorted, mode, avoid = [], pin = null) {
  const out = pin ? [pin] : [];
  const cost = m => m.race * 3 ** m.feat.filter(f => avoid.includes(f) || out.some(p => p.feat.includes(f))).length;
  while (out.length < 3) {
    let rest = sorted.filter(m => !out.includes(m) && !(pin && (m.base === pin.base || m.name === pin.name)));
    if (mode === 'home' && out.length < 2 && rest.some(isRecipe)) rest = rest.filter(isRecipe);
    if (!rest.length) break;
    out.push(rest.reduce((a, b) => cost(a) <= cost(b) ? a : b));
  }
  return out;
}

// 카드를 한 장만 띄울 때 쓴다(한 장 뽑기 화면). seed 는 recommend 에 준 것과 같은 것.
// pickThree 의 첫 칸만 쓰면 해먹기는 늘 레시피라서 일반 집밥 메뉴(김치찌개 등)가 아예 안 나온다.
// 그래서 해먹기는 세 번에 한 번을 일반 메뉴에서 고른다. 예전 3개 추천의 "레시피 2 : 일반 1"과 같은 비율이다.
function pickOne(sorted, mode, avoid, seed) {
  const plain = sorted.filter(m => !isRecipe(m));
  return pickThree(mode === 'home' && plain.length && hash01(seed + '일반') < 1 / 3 ? plain : sorted, mode, avoid)[0];
}

if (typeof module !== 'undefined') module.exports = { buildPool, recommend, pickThree, pickOne };
