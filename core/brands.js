// Brands that links impersonate, with their official registrable domains. Isomorphic: plain data and string code.
//
// `domains` lists only domains that are certainly official. A domain that is missing here makes a real brand
// site look like a non-official one, and a wrong domain here makes an attacker's domain look official, so
// when in doubt a domain is left out.
// `keywords` are distinctive tokens, never generic words such as `bank`, `post` or `mail`.

/** @typedef {{ id: string, name: string, domains: string[], keywords: string[] }} Brand */

/** @type {Brand[]} */
export const BRANDS = [
  // Korean banks and cards
  { id: 'kb', name: 'KB국민은행', domains: ['kbstar.com', 'kbcard.com'], keywords: ['kbstar', 'kbcard'] },
  { id: 'shinhan', name: '신한은행', domains: ['shinhan.com', 'shinhancard.com'], keywords: ['shinhan'] },
  { id: 'woori', name: '우리은행', domains: ['wooribank.com', 'wooricard.com'], keywords: ['woori', 'wooribank', 'wooricard'] },
  { id: 'hana', name: '하나은행', domains: ['hanabank.com', 'hanacard.co.kr'], keywords: ['hanabank', 'hanacard'] },
  { id: 'nonghyup', name: 'NH농협은행', domains: ['nonghyup.com'], keywords: ['nonghyup'] },
  { id: 'ibk', name: 'IBK기업은행', domains: ['ibk.co.kr'], keywords: ['ibk'] },
  { id: 'kakaobank', name: '카카오뱅크', domains: ['kakaobank.com'], keywords: ['kakaobank'] },
  { id: 'toss', name: '토스', domains: ['toss.im', 'tossbank.com'], keywords: ['toss', 'tossbank'] },
  { id: 'kbank', name: '케이뱅크', domains: ['kbanknow.com'], keywords: ['kbanknow'] },

  // Platforms
  { id: 'naver', name: '네이버', domains: ['naver.com'], keywords: ['naver'] },
  { id: 'kakao', name: '카카오', domains: ['kakao.com'], keywords: ['kakao'] },
  { id: 'daum', name: '다음', domains: ['daum.net'], keywords: ['daum'] },
  { id: 'coupang', name: '쿠팡', domains: ['coupang.com'], keywords: ['coupang'] },
  { id: 'baemin', name: '배달의민족', domains: ['baemin.com'], keywords: ['baemin'] },

  // Couriers
  { id: 'cjlogistics', name: 'CJ대한통운', domains: ['cjlogistics.com'], keywords: ['cjlogistics'] },
  { id: 'epost', name: '우체국택배', domains: ['epost.go.kr'], keywords: ['epost'] },
  { id: 'hanjin', name: '한진택배', domains: ['hanjin.com'], keywords: ['hanjin'] },
  { id: 'lotteglogis', name: '롯데글로벌로지스', domains: ['lotteglogis.com'], keywords: ['lotteglogis'] },
  // design.md lists logen.co.kr; 로젠택배's site is ilogen.com. logen.co.kr is left out because it is not certain.
  { id: 'logen', name: '로젠택배', domains: ['ilogen.com'], keywords: ['ilogen'] },

  // Public institutions
  { id: 'gov24', name: '정부24', domains: ['gov.kr'], keywords: ['gov24'] },
  { id: 'hometax', name: '국세청 홈택스', domains: ['hometax.go.kr'], keywords: ['hometax'] },
  { id: 'nhis', name: '국민건강보험공단', domains: ['nhis.or.kr'], keywords: ['nhis'] },
  { id: 'police', name: '경찰청', domains: ['police.go.kr'], keywords: [] },
  { id: 'spo', name: '대검찰청', domains: ['spo.go.kr'], keywords: ['spo'] },
  { id: 'fss', name: '금융감독원', domains: ['fss.or.kr'], keywords: ['fss'] },
  { id: 'kisa', name: '한국인터넷진흥원', domains: ['kisa.or.kr'], keywords: ['kisa'] },
  { id: 'wetax', name: '위택스', domains: ['wetax.go.kr'], keywords: ['wetax'] },
  // design.md also lists 0404.go.kr. Its owner could not be confirmed, so it is left out.

  // Telecom
  { id: 'tworld', name: 'SK텔레콤 T world', domains: ['tworld.co.kr'], keywords: ['tworld'] },
  { id: 'kt', name: 'KT', domains: ['kt.com'], keywords: ['kt'] },
  { id: 'uplus', name: 'LG U+', domains: ['uplus.co.kr'], keywords: ['uplus'] },

  // Global
  { id: 'google', name: 'Google', domains: ['google.com'], keywords: ['google'] },
  { id: 'apple', name: 'Apple', domains: ['apple.com'], keywords: ['apple'] },
  { id: 'icloud', name: 'iCloud', domains: ['icloud.com'], keywords: ['icloud'] },
  { id: 'microsoft', name: 'Microsoft', domains: ['microsoft.com'], keywords: ['microsoft'] },
  { id: 'live', name: 'Microsoft Live', domains: ['live.com'], keywords: [] },
  { id: 'office', name: 'Microsoft Office', domains: ['office.com'], keywords: ['office365'] },
  { id: 'amazon', name: 'Amazon', domains: ['amazon.com'], keywords: ['amazon'] },
  { id: 'paypal', name: 'PayPal', domains: ['paypal.com'], keywords: ['paypal'] },
  { id: 'netflix', name: 'Netflix', domains: ['netflix.com'], keywords: ['netflix'] },
  { id: 'github', name: 'GitHub', domains: ['github.com'], keywords: ['github'] },
  { id: 'facebook', name: 'Facebook', domains: ['facebook.com'], keywords: ['facebook'] },
  { id: 'instagram', name: 'Instagram', domains: ['instagram.com'], keywords: ['instagram'] },
  { id: 'dhl', name: 'DHL', domains: ['dhl.com'], keywords: ['dhl'] },
  { id: 'fedex', name: 'FedEx', domains: ['fedex.com'], keywords: ['fedex'] },
  { id: 'ups', name: 'UPS', domains: ['ups.com'], keywords: ['ups'] },
  { id: 'usps', name: 'USPS', domains: ['usps.com'], keywords: ['usps'] },

  // Developer tools: agents fetch installers and clone repositories, so impersonating these matters most there.
  // `python` has no keyword on purpose: `pypi` is one letter from `pypy`, a real project.
  { id: 'gitlab', name: 'GitLab', domains: ['gitlab.com'], keywords: ['gitlab'] },
  { id: 'docker', name: 'Docker', domains: ['docker.com', 'docker.io'], keywords: ['docker', 'dockerhub'] },
  { id: 'rust', name: 'Rust', domains: ['rust-lang.org', 'rustup.rs', 'crates.io'], keywords: ['rustup'] },
  { id: 'nodejs', name: 'Node.js', domains: ['nodejs.org'], keywords: ['nodejs'] },
  { id: 'nodesource', name: 'NodeSource', domains: ['nodesource.com'], keywords: ['nodesource'] },
  { id: 'npm', name: 'npm', domains: ['npmjs.com', 'npmjs.org'], keywords: ['npmjs'] },
  { id: 'python', name: 'Python', domains: ['python.org', 'pypi.org'], keywords: [] },
  { id: 'homebrew', name: 'Homebrew', domains: ['brew.sh'], keywords: ['homebrew'] },
  { id: 'huggingface', name: 'Hugging Face', domains: ['huggingface.co'], keywords: ['huggingface'] },
  { id: 'ollama', name: 'Ollama', domains: ['ollama.com'], keywords: ['ollama'] },
  { id: 'anaconda', name: 'Anaconda', domains: ['anaconda.com', 'anaconda.org'], keywords: ['anaconda'] },
  { id: 'anthropic', name: 'Anthropic', domains: ['anthropic.com', 'claude.ai', 'claude.com'], keywords: ['anthropic'] },
  { id: 'openai', name: 'OpenAI', domains: ['openai.com', 'chatgpt.com'], keywords: ['openai', 'chatgpt'] },
  { id: 'nvidia', name: 'NVIDIA', domains: ['nvidia.com'], keywords: ['nvidia'] },
];

/** Keywords shorter than this must match a whole token. Longer ones may also be a prefix or suffix of a token (`naverlogin`). */
const AFFIX_MIN = 5;

/** @type {Map<string, Brand>|null} */
let byDomain = null;

/**
 * The brand that owns a registrable domain, or null.
 * @param {string} registrable
 * @returns {Brand|null}
 */
export function findBrandByDomain(registrable) {
  if (typeof registrable !== 'string') return null;
  if (!byDomain) {
    byDomain = new Map();
    for (const b of BRANDS) for (const d of b.domains) byDomain.set(d, b);
  }
  return byDomain.get(registrable.trim().toLowerCase()) ?? null;
}

/**
 * Brands with a keyword in a name label, unless the registrable domain is one of that brand's own.
 * A keyword matches as a whole token (the label split on `-`, `.` and digits), or, for keywords of 5 or more
 * letters, as a prefix or suffix of a token. Results are ordered by the longest keyword matched, then by `BRANDS` order.
 * @param {string} label for example `kbstar-secure-login`
 * @param {string} [registrable] the registrable domain the label belongs to
 * @returns {Brand[]}
 */
export function brandKeywordsIn(label, registrable = '') {
  if (typeof label !== 'string' || label === '') return [];
  const tokens = label.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const own = typeof registrable === 'string' ? registrable.trim().toLowerCase() : '';
  /** @type {Array<{ brand: Brand, len: number, order: number }>} */
  const hits = [];
  BRANDS.forEach((brand, order) => {
    if (own && brand.domains.includes(own)) return;
    let len = 0;
    for (const kw of brand.keywords) {
      const hit = tokens.some((t) => t === kw || (kw.length >= AFFIX_MIN && (t.startsWith(kw) || t.endsWith(kw))));
      if (hit && kw.length > len) len = kw.length;
    }
    if (len > 0) hits.push({ brand, len, order });
  });
  hits.sort((a, b) => b.len - a.len || a.order - b.order);
  return hits.map((h) => h.brand);
}
