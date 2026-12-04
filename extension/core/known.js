// Curated list of names that AI models invented and that attackers registered or could register.
import { normalizeName } from './names.js';
import { CENSUS_KNOWN } from './known-census.js';

/**
 * @typedef {{ ecosystem: 'npm'|'pypi', name: string, alternative: string, note: string, source: string }} KnownEntry
 */

/** @type {KnownEntry[]} */
export const KNOWN = [
  {
    ecosystem: 'pypi',
    name: 'huggingface-cli',
    alternative: 'huggingface_hub',
    note: 'Invented by LLMs. An empty package under this name got 30,000+ downloads in three months and was in an Alibaba README. The real CLI ships with huggingface_hub (command: hf).',
    source: 'https://www.lasso.security/blog/ai-package-hallucinations',
  },
  {
    ecosystem: 'npm',
    name: 'react-codeshift',
    alternative: 'jscodeshift',
    note: 'Invented by LLMs; spread through 237 repositories via AI-generated agent skills. Now a placeholder.',
    source: 'https://labs.cloudsecurityalliance.org/research/csa-research-note-slopsquatting-ai-supply-chain-20260419',
  },
  {
    ecosystem: 'npm',
    name: 'arangodb',
    alternative: 'arangojs',
    note: 'ChatGPT recommended this non-existent package; a researcher registered it to prove the attack.',
    source: 'https://www.theregister.com/2024/03/28/ai_bots_hallucinate_software_packages',
  },
];

/**
 * Look a name up in the curated list, then in the census-generated list.
 * @param {'npm'|'pypi'} eco
 * @param {string} name
 * @returns {KnownEntry|null}
 */
export function findKnown(eco, name) {
  const n = normalizeName(eco, name);
  if (!n) return null;
  for (const list of [KNOWN, CENSUS_KNOWN]) {
    const hit = list.find((e) => e.ecosystem === eco && e.name === n);
    if (hit) return hit;
  }
  return null;
}
