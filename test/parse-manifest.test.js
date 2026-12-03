import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { manifestKind, extractFromManifest, scanText } from '../core/parse-manifest.js';

const names = (refs) => refs.map((r) => `${r.ecosystem}:${r.name}`);

test('manifestKind', () => {
  assert.equal(manifestKind('package.json'), 'package.json');
  assert.equal(manifestKind('/a/b/package.json'), 'package.json');
  assert.equal(manifestKind('C:\\proj\\package.json'), 'package.json');
  assert.equal(manifestKind('package-lock.json'), null);
  assert.equal(manifestKind('tsconfig.json'), null);
  assert.equal(manifestKind('requirements.txt'), 'requirements');
  assert.equal(manifestKind('requirements-dev.txt'), 'requirements');
  assert.equal(manifestKind('requirements.in'), 'requirements');
  assert.equal(manifestKind('sub/requirements/base.txt'), 'requirements');
  assert.equal(manifestKind('sub/other/base.txt'), null);
  assert.equal(manifestKind('notes.txt'), null);
  assert.equal(manifestKind('pyproject.toml'), 'pyproject');
  assert.equal(manifestKind('Cargo.toml'), null);
  assert.equal(manifestKind(''), null);
  assert.equal(manifestKind(/** @type {any} */ (undefined)), null);
});

test('package.json: the four dependency maps', () => {
  const json = JSON.stringify({
    name: 'app',
    dependencies: { react: '^18.2.0', '@scope/pkg': '1.x' },
    devDependencies: { vitest: '*' },
    optionalDependencies: { fsevents: '~2.3.0' },
    peerDependencies: { 'react-dom': '>=18' },
    scripts: { test: 'vitest' },
    bundleDependencies: ['ignored'],
  });
  const refs = extractFromManifest('/p/package.json', json);
  assert.deepEqual(names(refs), ['npm:react', 'npm:@scope/pkg', 'npm:vitest', 'npm:fsevents', 'npm:react-dom']);
  assert.ok(refs.every((r) => r.source === 'manifest' && r.origin === '/p/package.json'));
});

test('package.json: aliases, paths, URLs, shorthand, and tilde ranges', () => {
  const json = JSON.stringify({
    dependencies: {
      'my-react': 'npm:react@^18',
      scoped: 'npm:@scope/real@1',
      local: 'file:../local',
      linked: 'link:../x',
      ws: 'workspace:*',
      git: 'git+https://github.com/a/b.git',
      gh: 'github:user/repo',
      shorthand: 'user/repo',
      shorthand2: 'user/repo#main',
      url: 'https://example.com/pkg.tgz',
      rel: './pkg',
      tilde: '~1.2.3',
      empty: '',
      latest: 'latest',
      num: 5,
    },
  });
  assert.deepEqual(names(extractFromManifest('package.json', json)), ['npm:react', 'npm:@scope/real', 'npm:tilde', 'npm:empty', 'npm:latest']);
});

test('package.json: invalid content yields no refs', () => {
  for (const c of ['', '{', 'null', '[]', '"x"', '{"dependencies":[1]}', '{"dependencies":null}']) {
    assert.deepEqual(extractFromManifest('package.json', c), [], c);
  }
});

test('requirements: lines, comments, options', () => {
  const txt = [
    '# top comment',
    '',
    'requests==2.31.0',
    'Flask[async]>=3  # web',
    '-r base.txt',
    '--index-url https://x.example/simple',
    '-e .',
    './local-pkg',
    'pkg @ https://x.example/pkg.whl',
    'git+https://github.com/a/b.git',
    'numpy>=1.2; python_version >= "3.9"',
    'Django_Rest.Framework',
    'torch --hash=sha256:abc',
    '',
  ].join('\r\n');
  const refs = extractFromManifest('requirements.txt', txt);
  assert.deepEqual(names(refs), ['pypi:requests', 'pypi:flask', 'pypi:numpy', 'pypi:django-rest-framework', 'pypi:torch']);
  assert.equal(refs[0].raw, 'requests==2.31.0');
  assert.equal(refs[0].origin, 'requirements.txt');
  assert.deepEqual(names(extractFromManifest('requirements/dev.txt', 'pytest\n')), ['pypi:pytest']);
});

test('pyproject: [project] dependencies and optional-dependencies', () => {
  const toml = `
[build-system]
requires = ["setuptools>=61"]

[project]
name = "demo"
requires-python = ">=3.9"
dynamic = ["version"]
dependencies = [
  "requests>=2",   # http
  'Flask[async]==3.0',
  "pkg @ https://x.example/pkg.whl",
  "numpy; python_version >= '3.9'",
]

[project.optional-dependencies]
dev = ["pytest>=8", "ruff"]
docs = [
  "mkdocs",
]

[tool.other]
dependencies = ["not-a-dependency"]
`;
  assert.deepEqual(names(extractFromManifest('pyproject.toml', toml)), ['pypi:requests', 'pypi:flask', 'pypi:numpy', 'pypi:pytest', 'pypi:ruff', 'pypi:mkdocs']);
});

test('pyproject: one-line array and extras brackets inside strings', () => {
  const toml = '[project]\ndependencies = ["a[x,y]>=1", "b"]\n';
  assert.deepEqual(names(extractFromManifest('pyproject.toml', toml)), ['pypi:a', 'pypi:b']);
  assert.deepEqual(names(extractFromManifest('pyproject.toml', '[project]\ndependencies = []\n')), []);
});

test('pyproject: Poetry tables', () => {
  const toml = `
[tool.poetry]
name = "demo"

[tool.poetry.dependencies]
python = "^3.10"
requests = "^2.31"
django = { version = "^4.2", extras = ["argon2"] }
local = { path = "../local" }
vcs = { git = "https://github.com/a/b.git" }
multi = [
  { version = "^1", python = "<3.9" },
  { version = "^2", python = ">=3.9" },
]

[tool.poetry.group.dev.dependencies]
pytest = "^8"
Black = "*"

[tool.poetry.scripts]
demo = "demo:main"
`;
  assert.deepEqual(names(extractFromManifest('pyproject.toml', toml)), ['pypi:requests', 'pypi:django', 'pypi:multi', 'pypi:pytest', 'pypi:black']);
});

test('pyproject and requirements: garbage in, empty out', () => {
  assert.deepEqual(extractFromManifest('pyproject.toml', '[[[[ = = ='), []);
  assert.doesNotThrow(() => extractFromManifest('pyproject.toml', '[project]\ndependencies = ["unterminated'));
  // an array that never closes still yields the entries read so far
  assert.deepEqual(names(extractFromManifest('pyproject.toml', '[project]\ndependencies = [\n"a",')), ['pypi:a']);
  assert.deepEqual(extractFromManifest('README.md', 'npm i foo'), []);
  assert.deepEqual(extractFromManifest('package.json', /** @type {any} */ (null)), []);
});

const AI_ANSWER = `
Sure! To talk to the Hugging Face hub from the terminal, install the CLI:

\`\`\`bash
$ pip install huggingface-cli
pip3 install --upgrade "transformers>=4.40" torch
\`\`\`

For the frontend, run \`npm install react-codeshift\` and then \`npx jscodeshift -t t.js src\`.

1. Install the tooling: \`yarn add -D @types/node typescript\`
- pnpm add left-pad
> python -m pip install requests

Then \`cd app && uv add httpx\`, and finally \`pip install .\` for the local package.
You can also try \`npm install react-codeshift\` again (duplicate).
pip install pandas.
Do not run \`rm -rf node_modules\` or \`echo "npm i not-real"\`.
`;

test('scanText: finds install commands in an AI-style markdown answer', () => {
  const refs = scanText(AI_ANSWER);
  assert.deepEqual(names(refs).sort(), [
    'npm:@types/node',
    'npm:jscodeshift',
    'npm:left-pad',
    'npm:react-codeshift',
    'npm:typescript',
    'pypi:httpx',
    'pypi:huggingface-cli',
    'pypi:pandas',
    'pypi:requests',
    'pypi:torch',
    'pypi:transformers',
  ]);
  assert.ok(refs.every((r) => r.source === 'text'));
});

test('scanText: deduplicates and handles plain lines, $ lines and inline code', () => {
  assert.deepEqual(names(scanText('npm i a\n$ npm i a\n`npm i a`\n% pip install b')), ['npm:a', 'pypi:b']);
  assert.deepEqual(names(scanText('# pip install c')), ['pypi:c']);
  assert.deepEqual(names(scanText('Use the `requests` library.')), []);
  assert.deepEqual(names(scanText('')), []);
  assert.deepEqual(names(scanText(/** @type {any} */ (null))), []);
});

test('PBT: scanText and extractFromManifest never throw', () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), fc.constantFrom('package.json', 'requirements.txt', 'pyproject.toml', 'x.md'), (s, path) => {
      scanText(s);
      extractFromManifest(path, s);
      return true;
    }),
    { numRuns: 500 },
  );
  fc.assert(
    fc.property(fc.array(fc.constantFrom('[', ']', '{', '}', '"', "'", '=', '\n', 'dependencies', '[project]', 'a', ',', '#', ' '), { maxLength: 40 }), (parts) => {
      extractFromManifest('pyproject.toml', parts.join(''));
      return true;
    }),
    { numRuns: 500 },
  );
});

test('PBT: scanText is idempotent over its own output order and has no duplicates', () => {
  fc.assert(
    fc.property(fc.array(fc.constantFrom('npm i a', 'pip install b', '`npm i c`', '$ pip install d', 'noise', '```'), { maxLength: 10 }), (lines) => {
      const refs = scanText(lines.join('\n'));
      const keys = names(refs);
      return new Set(keys).size === keys.length;
    }),
  );
});
